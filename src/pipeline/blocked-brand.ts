import { z } from "zod";
import type { Gateway, LlmCtx } from "../llm/gateway.js";
import { loadPrompt } from "../llm/prompts.js";
import type { SearchHit } from "../net/search.js";
import { search as webSearch, searchConfigured } from "../net/search.js";
import { cleanName } from "./brand-info.js";
import { foreignCcTld } from "./decide.js";
import type { Fetcher } from "./probe.js";

/**
 * Thông tin brand khi trang chủ bị chặn (400 trở lên). Chữ trên trang chặn không phải của brand, nên lấy từ kết quả tìm kiếm:
 * trước hết là tiêu đề và mô tả mà công cụ tìm kiếm lưu cho chính các trang của brand (site:domain), thêm trang khác nhắc
 * tới domain khi còn ít. Không gọi lại site đang chặn, không đổi IP hay trình duyệt (spec, mục C5).
 * Long (31/12/2026): mục tiêu chính là lấy được nhiều thông tin brand nhất cho trang coupon.
 */
export interface BlockedInfo {
  name: string | null;
  /** Nguồn cho about và để đoán market, brand_type. Trống khi không tìm được gì. */
  text: string;
  brandType: "dtc" | "saas" | null;
  ownHits: number;
  otherHits: number;
  review: string[];
}

const hostOf = (u: string) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
export const onDomain = (u: string, domain: string) => { const h = hostOf(u); return h === domain || h.endsWith(`.${domain}`); };

const letters = (x: string) => x.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "");

/** Tên có khớp domain không: chữ của tên nằm trong domain, hoặc domain nằm trong chữ của tên (getillustrations / Get Illustrations). */
export function nameMatchesDomain(name: string, domain: string): boolean {
  const n = letters(name), stem = letters(domain.replace(/^www\./, "").split(".")[0] ?? "");
  return n.length >= 2 && stem.length >= 2 && (stem.includes(n) || n.includes(stem));
}

/**
 * Tên brand từ tiêu đề kết quả: đoạn (tách bởi |, –, —, -, :) khớp với domain. Lô 7 (31/12) lấy nhầm cả tiêu đề
 * "130K+ Free and Premium Vector Illustrations..." của getillustrations.com, nên đoạn không khớp domain thì bỏ.
 */
export function nameFromTitle(title: string, domain?: string): string | null {
  const parts = title.split(/\s[|–—-]\s|:\s/).map(x => x.trim()).filter(Boolean);
  const ok = (t: string) => !/^(home|homepage|welcome|access denied|just a moment)$/i.test(t);
  const pick = domain ? parts.find(p => ok(p) && nameMatchesDomain(p, domain)) : parts.find(ok);
  return pick ? cleanName(pick) : null;
}

const Market = z.enum(["US", "UK", "CA", "AU", "DE", "EU"]);
const Guess = z.object({
  name: z.string().nullable(),
  brand_type: z.enum(["dtc", "saas"]).nullable(),
  market: Market.nullable(),
  reason: z.string(),
});
export interface BrandGuess { name: string | null; brandType: "dtc" | "saas" | null; market: z.infer<typeof Market> | null; reason: string; marketDefaulted: boolean }

/**
 * Một lượt gọi model đọc kết quả tìm kiếm (Long chọn 31/12/2026), thay cho đoán bằng regex: tên, brand_type, market.
 * Tên không khớp domain thì bỏ. SaaS mà kết quả tiếng Anh không cho biết market thì đoán US (SaaS bán toàn cầu).
 * Mọi giá trị ở đây là đoán, nên brand vào hàng duyệt.
 */
export async function guessBlockedBrand(domain: string, text: string, gw: Gateway, ctx: LlmCtx): Promise<BrandGuess> {
  const g = await gw.callJson(ctx, "blocked_brand", Guess, loadPrompt("blocked-brand", { domain }), text.slice(0, 6000));
  const name = g.name && nameMatchesDomain(g.name, domain) ? cleanName(g.name) : null;
  let market = g.market;
  let marketDefaulted = false;
  const english = !/[äöüßéèàñ]/i.test(text) && /\b(the|and|for|with|your)\b/i.test(text);
  if (!market && g.brand_type === "saas" && english) { market = "US"; marketDefaulted = true; }
  return { name, brandType: g.brand_type, market, reason: g.reason.slice(0, 200), marketDefaulted };
}

/**
 * Một lượt gọi model đọc chữ trang chủ khi trang đọc được mà luật không ra market hoặc brand_type (Long chọn 31/12/2026, sửa D).
 * Domain có đuôi nước ngoài market (.se, .pk...) thì không nhận market model đoán. SaaS tiếng Anh không rõ market thì đoán US.
 * Mọi giá trị ở đây là đoán, nên brand vào hàng duyệt.
 */
export async function guessHomeBrand(domain: string, lang: string | null, text: string, gw: Gateway, ctx: LlmCtx): Promise<BrandGuess> {
  const g = await gw.callJson(ctx, "home_brand", Guess, loadPrompt("home-brand", { domain, lang: lang ?? "unknown" }), text.slice(0, 6000));
  const name = g.name && nameMatchesDomain(g.name, domain) ? cleanName(g.name) : null;
  let market = foreignCcTld(domain) ? null : g.market;
  let marketDefaulted = false;
  const english = (!lang || lang.toLowerCase().startsWith("en")) && /\b(the|and|for|with|your)\b/i.test(text);
  if (!market && g.brand_type === "saas" && english && !foreignCcTld(domain)) { market = "US"; marketDefaulted = true; }
  return { name, brandType: g.brand_type, market, reason: g.reason.slice(0, 200), marketDefaulted };
}

/** Đoán dtc hay saas từ chữ của kết quả tìm kiếm. Hòa hoặc không có dấu hiệu thì null. */
export function brandTypeFromText(text: string): "dtc" | "saas" | null {
  const saas = (text.match(/\b(free trial|per month|\/mo\b|per user|pricing plans?|subscription plans?|software|saas|sign up free|start (your )?free|api\b|dashboard|no credit card)/gi) ?? []).length;
  const dtc = (text.match(/\b(shop now|shop (our|the)|add to cart|free shipping|ships? (to|within|worldwide)|our products|buy (now|online)|handmade|collection|store\b)/gi) ?? []).length;
  if (saas > dtc) return "saas";
  if (dtc > saas) return "dtc";
  return null;
}

const line = (h: SearchHit) => `- ${h.title.trim()}: ${h.snippet.replace(/\s+/g, " ").trim()} (${h.url})`;

export async function blockedBrandInfo(domain: string, deps: { search?: typeof webSearch; fetcher?: Fetcher; configured?: () => boolean } = {}): Promise<BlockedInfo> {
  const find = deps.search ?? webSearch;
  const configured = deps.configured ?? (deps.search ? () => true : searchConfigured);
  const out: BlockedInfo = { name: null, text: "", brandType: null, ownHits: 0, otherHits: 0, review: [] };
  if (!configured()) { out.review.push("blocked_search_skipped: search not configured"); return out; }
  const bare = domain.toLowerCase().replace(/^www\./, "");
  const stem = bare.split(".")[0]!;
  const own: SearchHit[] = [];
  const other: SearchHit[] = [];
  const add = (hits: SearchHit[]) => {
    for (const h of hits) {
      if (!h.snippet?.trim() && !h.title?.trim()) continue;
      if (onDomain(h.url, bare)) { if (!own.some(o => o.url === h.url)) own.push(h); }
      else if (`${h.title} ${h.snippet} ${h.url}`.toLowerCase().includes(stem) && !other.some(o => o.url === h.url)) other.push(h);
    }
  };
  try {
    add(await find(`site:${bare}`, { count: 8, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}) }));
    if (own.length < 3) add(await find(`"${bare}"`, { count: 8, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}) }));
  } catch (e) { out.review.push(`blocked_search_failed: ${String(e).slice(0, 120)}`); }
  const others = other.slice(0, 3);
  out.ownHits = own.length; out.otherHits = others.length;
  if (!own.length && !others.length) { out.review.push("blocked_search_empty: no search results for the brand"); return out; }
  const isHome = (h: SearchHit) => { try { const p = new URL(h.url).pathname; return p === "/" || p === ""; } catch { return false; } };
  out.name = [...own.filter(isHome), ...own.filter(h => !isHome(h))].map(h => nameFromTitle(h.title, bare)).find(Boolean) ?? null;
  out.text = [
    own.length ? `Search result titles and descriptions of the brand's own pages on ${bare}:\n${own.slice(0, 8).map(line).join("\n")}` : "",
    others.length ? `Other pages that mention ${bare}:\n${others.map(line).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
  out.brandType = brandTypeFromText(own.length ? own.map(h => `${h.title} ${h.snippet}`).join(" ") : out.text);
  return out;
}
