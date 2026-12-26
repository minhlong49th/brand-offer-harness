import { cfg } from "../config.js";
import type { Candidate } from "../schema.js";

export interface ScoreInput { c: Candidate; secondSource?: boolean; verifyMethod?: "api" | "playwright" | "browser_agent"; today?: string }

/** Bảng điểm mục C7. Trọng số đọc từ scoring trong harness.yaml, nên đổi trọng số không cần sửa code. */
export function score({ c, secondSource = false, verifyMethod, today = new Date().toISOString().slice(0, 10) }: ScoreInput)
  : { score: number; parts: Record<string, number>; review?: string } {
  const w = cfg().scoring;
  if (c.source === "exclusive" || c.status === "user_provided") return { score: 1, parts: { exclusive: 1 } };
  if (c.ends && c.ends < today) return { score: 0, parts: { expired: 0 } };
  if (c.status === "coupons_disabled" && c.kind === "code") return { score: 0, parts: { coupons_disabled: 0 } };
  if (c.status === "cart_failed") {
    const conditional = c.first_order_only || c.min_order !== null || c.product !== null;
    return { score: 0, parts: { cart_failed: 0 }, review: c.source === "brand_site" || conditional ? "cart_failed_needs_review" : undefined };
  }
  const parts: Record<string, number> = { source: w.source[c.source] };
  if (c.status === "cart_ok") parts.cart = verifyMethod === "browser_agent" ? w.cart_ok_browser_agent : w.cart_ok_api;
  if (secondSource) parts.second_source = w.second_source;
  const fetched = Date.parse(c.evidence.fetched_at);
  if (Number.isFinite(fetched) && Date.now() - fetched < w.fresh_hours * 3600 * 1000) parts.fresh = w.fresh;
  const total = Math.min(1, Object.values(parts).reduce((a, b) => a + b, 0));
  return { score: Math.round(total * 100) / 100, parts };
}

/** Khóa của một offer qua các lần chạy: cùng loại, code, kiểu giảm và mức giảm là cùng offer. */
export const offerKey = (o: Pick<Candidate, "kind" | "code" | "discount_type" | "value">) =>
  [o.kind, (o.code ?? "").toUpperCase(), o.discount_type, o.value ?? ""].join("|");
