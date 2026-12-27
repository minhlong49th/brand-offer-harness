import type { Candidate } from "../schema.js";

/** Có mức giảm hay ưu đãi cụ thể trong câu trích: %, số tiền, free shipping, quà, mua X tặng Y, combo. */
const CONCRETE = /(\d+(\.\d+)?\s?%|[$£€]\s?\d|\d+\s?(usd|gbp|aud|cad|eur)\b|free (shipping|delivery|gift|trial|sample)|\bbogo\b|buy\s+\d+\s*,?\s*get|\d+\s+for\s+\d+|bundle|half price|\boff\b)/i;
/** Không phải giảm giá: bảo hiểm giao hàng, hoàn tiền, đổi trả. */
const NOT_A_DISCOUNT = /(shipping protection|package protection|route protection|shipping insurance|free returns?|money[- ]back|refund)/i;
/** Ngày hội đã qua: Black Friday và Cyber Monday chỉ hợp lệ từ 15/11 tới 5/12. */
const BF = /(black friday|cyber monday|\bbfcm\b)/i;

const inBfWindow = (today: string) => { const md = today.slice(5); return md >= "11-15" && md <= "12-05"; };

/**
 * Lý do bỏ một deal đáng ngờ, hoặc null nếu giữ. Code không qua đây: code đã có bước thử giỏ.
 * Bắt các lỗi bảng dò deal ngày 27/12 tìm ra: banner không có mức giảm, thứ không phải giảm giá,
 * deal Black Friday còn sót, và deal chỉ là chữ quảng cáo cho một code đã có.
 */
export function dealProblem(c: Candidate, codes: string[], today = new Date().toISOString().slice(0, 10)): string | null {
  if (c.kind !== "deal") return null;
  const q = c.evidence.quote;
  // "Free shipping & free returns" vẫn là deal free shipping: chỉ bỏ khi câu trích không có ưu đãi nào khác.
  if (NOT_A_DISCOUNT.test(q) && !/(\d+\s?%\s*off|[$£€]\s?\d+\s*off|free (shipping|delivery))/i.test(q)) return "not_a_discount";
  if (c.discount_type === "other" && !CONCRETE.test(q)) return "no_offer_in_quote";
  if ((c.discount_type === "percent" || c.discount_type === "amount" || c.discount_type === "up_to_percent") && c.value === null) return "no_value";
  if (BF.test(q) && !inBfWindow(today)) return "event_over";
  const up = q.toUpperCase();
  if (codes.some(code => code.length >= 4 && new RegExp(`\\b${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(up))) return "duplicate_of_code";
  return null;
}

export function filterDeals(cands: Candidate[], today?: string): { kept: Candidate[]; dropped: { c: Candidate; reason: string }[] } {
  const codes = cands.filter(c => c.kind === "code" && c.code).map(c => c.code!.toUpperCase());
  const kept: Candidate[] = [];
  const dropped: { c: Candidate; reason: string }[] = [];
  for (const c of cands) {
    const why = dealProblem(c, codes, today);
    if (why) dropped.push({ c, reason: why }); else kept.push(c);
  }
  return { kept, dropped };
}

/** "Sitewide" chỉ khi câu trích nói vậy; không thì để trống phạm vi để title không hứa nhiều hơn trang. */
export const saysSitewide = (quote: string) => /(sitewide|site-wide|storewide|store-wide|everything|entire (store|site|order)|all (orders|products|items))/i.test(quote);
