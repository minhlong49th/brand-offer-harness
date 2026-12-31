import { tool } from "ai";
import { z } from "zod";
import { cfg } from "../config.js";
import { NotAllowedError, assertAllowed } from "../net/allow.js";
import { robotsAllows } from "../net/robots.js";
import { search, searchConfigured } from "../net/search.js";
import { DiscountType, type Candidate } from "../schema.js";
import type { Gateway, LlmCtx } from "../llm/gateway.js";
import { loadPrompt } from "../llm/prompts.js";
import { readable } from "./collect-pages.js";
import { HINT_SITES } from "./hints/index.js";
import type { Fetcher } from "./probe.js";
import { snippets } from "./snippets.js";
import { readFileSync } from "node:fs";

/** Trang coupon Long đã tắt, đọc từ config/blocklists.json để nêu tên trong prompt. */
function disabledSites(): string[] {
  try {
    const j = JSON.parse(readFileSync(new URL("../../config/blocklists.json", import.meta.url), "utf8"));
    return (j.disabled_coupon_sites ?? []) as string[];
  } catch { return []; }
}

export const Finding = z.object({
  kind: z.enum(["code", "deal"]),
  code: z.string().nullable(),
  discount_type: DiscountType,
  value: z.number().nullable(),
  min_order: z.number().nullable(),
  ends: z.string().nullable(),
  source_url: z.string().url(),
  quote: z.string().min(5).max(400),
});
export type Finding = z.infer<typeof Finding>;

const hostIs = (h: string, d: string) => h === d || h.endsWith(`.${d}`);

/** Trang agent được đọc: domain brand, site gợi ý đang bật, và trang khác không phải coupon site đang tắt hay link affiliate. */
export function allowedForTopup(url: string, domain: string, mode: "bounded" | "long_prompt" = "bounded"): boolean {
  let u: URL;
  try { u = new URL(url); assertAllowed(u); } catch (e) { if (e instanceof NotAllowedError || e instanceof TypeError) return false; throw e; }
  // Agent đọc chữ của trang lạ, nên một trang có thể bảo nó đọc http://<service nội bộ>. Chỉ cho https và cổng mặc định;
  // IP thật sau khi phân giải DNS còn được kiểm ở net/http.ts.
  if (u.protocol !== "https:" || (u.port && u.port !== "443") || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  const bare = domain.replace(/^www\./, "");
  if (hostIs(host, bare)) return true;
  const hint = HINT_SITES.find(s => hostIs(host, s.host));
  if (hint) return Boolean(cfg().hints[hint.site]?.enabled);
  // Trang coupon Long đã tắt (blocklists.json) bị assertAllowed chặn ở trên. Trang khác được đọc ở cả hai chế độ:
  // prompt của Long (27/12) tìm qua nhiều trang coupon; robots.txt vẫn được kiểm trước mỗi lần đọc.
  return true;
}

/**
 * Agent tìm thêm offer khi brand chưa đủ min_offers. Số lượt tìm và số bước có giới hạn cứng trong code.
 * Ứng viên trả về chưa được tin: run-brand cho qua recheckSources rồi thử giỏ.
 */
export async function topup(brand: { brand: string; domain: string }, have: Candidate[], usable: number, gw: Gateway, ctx: LlmCtx,
  fetcher: Fetcher, deps: { search?: typeof search } = {}): Promise<{ candidates: Candidate[]; searches: number; reads: number }> {
  const c = cfg();
  const mode = c.topup.mode;
  if (mode === "off") return { candidates: [], searches: 0, reads: 0 };
  if (!deps.search && !searchConfigured()) throw new Error("search not configured: set SEARCH_PROVIDER and its key in .env");
  const find = deps.search ?? search;
  const lp = c.topup.long_prompt;
  const want = mode === "long_prompt" ? lp.max_offers : Math.max(1, c.min_offers - usable + 2);
  const maxSearches = mode === "long_prompt" ? lp.max_search_queries : c.topup.max_search_queries;
  const maxSteps = mode === "long_prompt" ? lp.max_tool_calls : c.topup.max_tool_calls;
  let searches = 0, reads = 0;
  const found: Finding[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const vars = { brand: brand.brand, domain: brand.domain, today,
    have: have.map(h => h.code ?? `${h.discount_type} ${h.value ?? ""}`.trim()).join(", ") || "none",
    sites: HINT_SITES.filter(s => c.hints[s.site]?.enabled).map(s => s.host).join(", ") || "none",
    want: String(want), disabled: disabledSites().join(", ") || "none" };
  const tools = {
    web_search: tool({
      description: "Search the web. Returns titles, URLs and snippets.",
      inputSchema: z.object({ q: z.string().min(2).max(200) }),
      execute: async ({ q }) => {
        if (++searches > maxSearches) return "Search limit reached.";
        const hits = await find(q, { count: 6, fetcher });
        return hits.filter(h => allowedForTopup(h.url, brand.domain, mode)).map(h => `${h.title}\n${h.url}\n${h.snippet}`).join("\n\n") || "No results.";
      },
    }),
    read_page: tool({
      description: "Read the text of one page. Only pages on the store's site or allowed coupon sites can be read.",
      inputSchema: z.object({ url: z.string().url() }),
      execute: async ({ url }) => {
        if (!allowedForTopup(url, brand.domain, mode)) return "Not allowed.";
        if (!(await robotsAllows(url, fetcher))) return "Not allowed by robots.txt.";
        reads++;
        const res = await fetcher(url, { accept: "text/html" });
        if (!res.ok) return `HTTP ${res.status}`;
        const text = snippets(readable(await res.text()));
        return (text || "No offer text on this page.").slice(0, c.llm.max_input_chars / 2);
      },
    }),
    report_offer: tool({
      description: "Report one offer seen on a page you read. Copy the quote exactly.",
      inputSchema: Finding,
      execute: async f => {
        if (found.length >= want) return "Enough offers reported. Stop.";
        if (!allowedForTopup(f.source_url, brand.domain, mode)) return "Source not allowed.";
        found.push(f);
        return "ok";
      },
    }),
  };
  const system = loadPrompt(mode === "long_prompt" ? "topup-long" : "topup-search", vars);
  await gw.runAgent(ctx, "topup", { system, prompt: `Find up to ${want} more public offers for ${brand.domain}.`, tools, maxSteps });
  const candidates: Candidate[] = found.map(f => {
    const onBrand = allowedForTopup(f.source_url, brand.domain, "long_prompt") && hostIs(new URL(f.source_url).hostname, brand.domain.replace(/^www\./, ""));
    return {
      kind: f.kind, code: f.kind === "code" ? f.code : null, discount_type: f.discount_type,
      value: ["free_shipping", "free_trial", "other"].includes(f.discount_type) ? null : f.value,
      min_order: f.min_order && f.min_order > 0 ? f.min_order : null, product: null, first_order_only: /first (order|purchase)|new customer/i.test(f.quote),
      ends: f.ends && /^\d{4}-\d{2}-\d{2}$/.test(f.ends) ? f.ends : null,
      target_url: f.kind === "deal" ? (onBrand ? f.source_url : `https://${brand.domain}/`) : null,
      source: "topup", status: "hint_only",
      evidence: { url: f.source_url, quote: f.quote, fetched_at: new Date().toISOString() },
    };
  });
  return { candidates, searches: Math.min(searches, maxSearches), reads };
}
