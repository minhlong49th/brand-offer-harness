import type { Offer } from "../schema.js";

/** Giữ offer đạt ngưỡng, xếp theo điểm, tối đa maxOffers, trong đó tối đa maxCodes code; khi điểm gần nhau ưu tiên đủ loại. */
export function selectOffers(offers: Offer[], threshold: number, maxOffers: number, maxCodes: number): { published: Offer[]; held: Offer[] } {
  const pass = offers.filter(o => o.score >= threshold).sort((a, b) => b.score - a.score);
  const published: Offer[] = [];
  const want = (o: Offer) => (o.discount_type === "free_shipping" && !published.some(p => p.discount_type === "free_shipping"))
    || (o.first_order_only && !published.some(p => p.first_order_only));
  const pool = [...pass];
  while (pool.length && published.length < maxOffers) {
    const top = pool[0]!.score;
    const near = pool.filter(o => top - o.score <= 0.05);
    const pick = near.find(want) ?? pool[0]!;
    pool.splice(pool.indexOf(pick), 1);
    if (pick.kind === "code" && published.filter(p => p.kind === "code").length >= maxCodes) continue;
    published.push(pick);
  }
  return { published, held: offers.filter(o => !published.includes(o)) };
}
