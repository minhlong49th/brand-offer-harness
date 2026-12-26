import type { Candidate } from "../schema.js";

const SOURCE: Record<Candidate["source"], number> = { exclusive: 1, brand_site: 0.7, tenereteam: 0.35, hotdeals: 0.35, topup: 0.3 };

export interface ScoreInput { c: Candidate; secondSource?: boolean; verifyMethod?: "api" | "playwright" | "browser_agent"; today?: string }

/** Bảng điểm mục C7 của spec (bản đầu, trọng số chỉnh sau khi có dữ liệu). Kết quả và từng thành phần. */
export function score({ c, secondSource = false, verifyMethod, today = new Date().toISOString().slice(0, 10) }: ScoreInput)
  : { score: number; parts: Record<string, number>; review?: string } {
  if (c.source === "exclusive" || c.status === "user_provided") return { score: 1, parts: { exclusive: 1 } };
  if (c.ends && c.ends < today) return { score: 0, parts: { expired: 0 } };
  if (c.status === "coupons_disabled" && c.kind === "code") return { score: 0, parts: { coupons_disabled: 0 } };
  if (c.status === "cart_failed") {
    const conditional = c.first_order_only || c.min_order !== null || c.product !== null;
    return { score: 0, parts: { cart_failed: 0 }, review: c.source === "brand_site" || conditional ? "cart_failed_needs_review" : undefined };
  }
  const parts: Record<string, number> = { source: SOURCE[c.source] };
  if (c.status === "cart_ok") parts.cart = verifyMethod === "browser_agent" ? 0.3 : 0.4;
  if (secondSource) parts.second_source = 0.15;
  const fetched = Date.parse(c.evidence.fetched_at);
  if (Number.isFinite(fetched) && Date.now() - fetched < 24 * 3600 * 1000) parts.fresh = 0.05;
  const total = Math.min(1, Object.values(parts).reduce((a, b) => a + b, 0));
  return { score: Math.round(total * 100) / 100, parts };
}
