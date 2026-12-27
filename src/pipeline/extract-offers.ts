import { z } from "zod";
import type { Gateway, LlmCtx } from "../llm/gateway.js";
import { loadPrompt } from "../llm/prompts.js";
import type { Candidate } from "../schema.js";
import type { Page } from "./collect-pages.js";
import { snippets } from "./snippets.js";

const RawOffer = z.object({
  kind: z.enum(["code", "deal"]),
  code: z.string().nullable(),
  discount_type: z.enum(["percent", "amount", "up_to_percent", "free_shipping", "free_trial", "other"]),
  value: z.number().nullable(),
  min_order: z.number().nullable(),
  product: z.string().nullable(),
  first_order_only: z.boolean(),
  ends: z.string().nullable(),
  quote: z.string().max(400),
});
export const ExtractResult = z.object({ offers: z.array(RawOffer).max(15) });

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
import { loose, quoteOnPage } from "./quote-match.js";

export interface Dropped { offer: z.infer<typeof RawOffer>; reason: string }

/**
 * Trích offer từ các trang của brand. Sau khi model trả về, quote phải nằm nguyên văn trong text đã gửi
 * và code phải nằm trong quote; sai thì bỏ, để model không tự bịa code.
 */
export async function extractOffers(pages: Page[], currency: string | null, gw: Gateway, ctx: LlmCtx, today = new Date().toISOString().slice(0, 10),
  passes = 1): Promise<{ candidates: Candidate[]; dropped: Dropped[]; skipped: boolean }> {
  const parts = pages.map(p => ({ p, s: snippets(p.text) })).filter(x => x.s);
  if (!parts.length) return { candidates: [], dropped: [], skipped: true };
  const input = parts.map(x => `=== PAGE ${x.p.url}\n${x.s}`).join("\n\n");
  const system = loadPrompt("extract-offers", { currency: currency ?? "unknown", today });
  // Cùng trang, model vẫn trả khác nhau giữa các lần gọi (lần chạy 9a và 9b: 9/30 brand khác). Đọc nhiều lượt rồi gộp,
  // bỏ trùng theo kind, code, loại, mức, đơn tối thiểu và sản phẩm. Lượt sau lỗi thì giữ kết quả các lượt trước.
  const raw: z.infer<typeof RawOffer>[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < Math.max(1, passes); i++) {
    let res: z.infer<typeof ExtractResult>;
    try { res = await gw.callJson(ctx, i === 0 ? "extract_offers" : `extract_offers_${i + 1}`, ExtractResult, system, input); }
    catch (e) { if (i === 0) throw e; break; }
    for (const o of res.offers) {
      const k = [o.kind, (o.code ?? "").toUpperCase(), o.discount_type, o.value ?? "", o.min_order ?? "", norm(o.product ?? "")].join("|");
      if (seen.has(k)) continue;
      seen.add(k); raw.push(o);
    }
  }
  const candidates: Candidate[] = [];
  const dropped: Dropped[] = [];
  for (const o of raw) {
    const page = parts.find(x => norm(x.s).includes(norm(o.quote))) ?? parts.find(x => quoteOnPage(o.quote, x.s));
    if (!o.quote.trim() || !page) { dropped.push({ offer: o, reason: "quote_not_on_page" }); continue; }
    if (o.kind === "code" && (!o.code || !loose(o.quote).includes(loose(o.code)))) { dropped.push({ offer: o, reason: "code_not_in_quote" }); continue; }
    if (o.kind === "deal" && o.code) { dropped.push({ offer: o, reason: "deal_with_code" }); continue; }
    if ((o.discount_type === "percent" || o.discount_type === "up_to_percent") && (o.value === null || o.value <= 0 || o.value > 100)) {
      dropped.push({ offer: o, reason: "bad_percent" }); continue;
    }
    const ends = o.ends && /^\d{4}-\d{2}-\d{2}$/.test(o.ends) ? o.ends : null;
    if (ends && ends < today) { dropped.push({ offer: o, reason: "expired" }); continue; }
    candidates.push({
      kind: o.kind, code: o.kind === "code" ? o.code : null, discount_type: o.discount_type,
      value: o.discount_type === "free_shipping" || o.discount_type === "free_trial" || o.discount_type === "other" ? null : o.value,
      min_order: o.min_order && o.min_order > 0 ? o.min_order : null, product: o.product, first_order_only: o.first_order_only,
      ends, target_url: o.kind === "deal" ? page.p.url : null, source: "brand_site",
      evidence: { url: page.p.url, quote: o.quote.slice(0, 400), fetched_at: new Date().toISOString() },
      status: "brand_display",
    });
  }
  return { candidates, dropped, skipped: false };
}
