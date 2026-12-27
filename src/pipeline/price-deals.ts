import type { Candidate } from "../schema.js";
import type { Fetcher } from "./probe.js";

/**
 * Deal tính từ giá của Shopify: giá gốc (compare_at_price) và giá bán (price) trong products.json, chỉ đọc JSON công khai
 * của store, không thêm vào giỏ. Ra hai loại, giống cách đáp án mẫu ghi:
 * - "Up to X% Off <collection>": mức giảm lớn nhất trong một collection có ít nhất 2 sản phẩm đang giảm.
 * - "X% Off <sản phẩm>": sản phẩm (thường là bundle) giảm nhiều nhất.
 * products.json trả giá theo tiền của store, nên deal số tiền chỉ ra khi tiền của store trùng tiền của market.
 */
export interface PriceDealOpts {
  maxCollections: number; collectionDeals: number; productDeals: number; minPercent: number;
  /** Collection có link trên menu của store, đọc trước. */
  navCollections?: string[];
  /** Tiền của store trùng tiền của market: khi đó sản phẩm giảm từ minAmount trở lên ra deal "$X Off". */
  sameCurrency?: boolean; minAmount?: number;
}

interface Variant { price?: string | number; compare_at_price?: string | number | null; available?: boolean }
interface Product { title?: string; handle?: string; variants?: Variant[] }
interface Collection { title?: string; handle?: string; products_count?: number }

const SKIP = /^(all|frontpage|home|home-page|homepage|all-products|shop-all|new|new-arrivals|best-?sellers?|featured|gift-?cards?)$/i;
/** Collection và sản phẩm không dành cho khách mua lẻ thường (thấy ở lần chạy 6: "Wholesale Order Form", "Local China Warehouse", "OPEN BOX"). */
const NOT_RETAIL = /\b(wholesale|b2b|trade[- ]only|bulk[- ]order|warehouse|open[- ]box|refurbished|renewed|pre[- ]?owned|second[- ]hand|damaged|staff[- ]only|employee[- ]only|vip[- ]only|members?[- ]only|order[- ]form)\b/i;

/** Mức giảm lớn nhất và nhỏ nhất (phần trăm, làm tròn xuống) trên các biến thể còn hàng của một sản phẩm. */
export function productDiscount(p: Product): { max: number; min: number; amount: number } | null {
  const pcts: number[] = [];
  let amount = 0;
  for (const v of p.variants ?? []) {
    if (v.available === false) continue;
    const price = Number(v.price), was = Number(v.compare_at_price);
    if (!Number.isFinite(price) || !Number.isFinite(was) || was <= 0 || price <= 0 || was <= price) { pcts.push(0); continue; }
    pcts.push(Math.floor(((was - price) / was) * 100));
    amount = Math.max(amount, Math.round((was - price) * 100) / 100);
  }
  if (!pcts.length) return null;
  const max = Math.max(...pcts);
  return max > 0 && max < 100 ? { max, min: Math.min(...pcts), amount } : null;
}

/** Tên cho title (title tối đa 60 ký tự, phần đầu "Up to 50% Off " chiếm khoảng 15): giữ 40 ký tự, cắt ở ranh giới từ. */
export function clean(s: string): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= 40) return t;
  const cut = t.slice(0, 41).replace(/\s+\S*$/, "");
  return (cut || t.slice(0, 40)).replace(/[\s,|:–-]+$/, "");
}

async function json<T>(fetcher: Fetcher, url: string): Promise<T | null> {
  try {
    const r = await fetcher(url, { accept: "application/json" });
    if (!r.ok) { await r.body?.cancel().catch(() => undefined); return null; }
    return (await r.json()) as T;
  } catch { return null; }
}

export async function priceDeals(domain: string, fetcher: Fetcher, o: PriceDealOpts, now = new Date().toISOString())
  : Promise<{ candidates: Candidate[]; review: string[] }> {
  const base = `https://${domain}`;
  const out: Candidate[] = [];
  const review: string[] = [];
  const deal = (dt: Candidate["discount_type"], value: number, product: string, path: string, quote: string): Candidate => ({
    kind: "deal", code: null, discount_type: dt, value, min_order: null, product, first_order_only: false, ends: null,
    target_url: `${base}${path}`, source: "brand_site", status: "brand_display",
    evidence: { url: `${base}${path}`, quote: `price data: ${quote}`.slice(0, 400), fetched_at: now },
  });

  // Collection
  const cols = (await json<{ collections?: Collection[] }>(fetcher, `${base}/collections.json?limit=250`))?.collections ?? [];
  const nav = (o.navCollections ?? []).map(h => h.toLowerCase());
  const navRank = (h: string) => { const i = nav.indexOf(h.toLowerCase()); return i < 0 ? Infinity : i; };
  const saleish = (h: string) => (/sale|clearance|outlet|deal|offer/i.test(h) ? 0 : 1);
  const picked = cols.filter(c => c.handle && !SKIP.test(c.handle) && !NOT_RETAIL.test(`${c.handle} ${c.title ?? ""}`.replace(/-/g, " ")) && (c.products_count ?? 1) > 1)
    // Thứ tự: collection sale, rồi collection có link trên menu (theo thứ tự menu), rồi collection nhiều sản phẩm nhất.
    .sort((a, b) => saleish(a.handle!) - saleish(b.handle!) || navRank(a.handle!) - navRank(b.handle!)
      || (b.products_count ?? 0) - (a.products_count ?? 0))
    .slice(0, o.maxCollections);
  const colDeals: { c: Candidate; pct: number; n: number }[] = [];
  for (const col of picked) {
    const prods = (await json<{ products?: Product[] }>(fetcher, `${base}/collections/${col.handle}/products.json?limit=250`))?.products ?? [];
    const ds = prods.map(productDiscount).filter((x): x is NonNullable<ReturnType<typeof productDiscount>> => x !== null && x.max >= o.minPercent);
    if (ds.length < 2) continue;
    const pct = Math.max(...ds.map(x => x.max));
    const name = clean(col.title ?? col.handle!);
    colDeals.push({ pct, n: ds.length, c: deal("up_to_percent", pct, name, `/collections/${col.handle}`,
      `${ds.length} of ${prods.length} products in "${name}" are below their compare-at price, up to ${pct}% off`) });
  }
  colDeals.sort((a, b) => b.pct - a.pct || b.n - a.n);
  const seenPct = new Set<number>();
  for (const x of colDeals) {
    if (out.length >= o.collectionDeals) break;
    if (seenPct.has(x.pct)) continue; // cùng mức giảm thường là cùng một nhóm sản phẩm nằm ở nhiều collection
    seenPct.add(x.pct); out.push(x.c);
  }

  // Sản phẩm
  const prods = (await json<{ products?: Product[] }>(fetcher, `${base}/products.json?limit=250`))?.products ?? [];
  const top = prods.map(p => ({ p, d: productDiscount(p) }))
    .filter((x): x is { p: Product; d: NonNullable<ReturnType<typeof productDiscount>> } => x.d !== null && x.d.max >= o.minPercent && Boolean(x.p.handle && x.p.title)
      && !NOT_RETAIL.test(`${x.p.title} ${x.p.handle}`.replace(/-/g, " ")))
    .sort((a, b) => b.d.max - a.d.max).slice(0, o.productDeals);
  for (const { p, d } of top) {
    const name = clean(p.title!);
    // Sản phẩm giá cao (bundle, máy) giảm nhiều tiền thì ghi số tiền, như "Save $124 on Travel Bundle" trong đáp án.
    if (o.sameCurrency && d.amount >= (o.minAmount ?? 50)) {
      out.push(deal("amount", d.amount, name, `/products/${p.handle}`, `"${name}" is ${d.amount} below its compare-at price`));
      continue;
    }
    out.push(deal(d.min === d.max ? "percent" : "up_to_percent", d.max, name, `/products/${p.handle}`,
      `"${name}" is below its compare-at price, ${d.min === d.max ? "" : "up to "}${d.max}% off`));
  }
  if (out.length) review.push(`price data: ${out.length} deals from compare-at prices`);
  return { candidates: out, review };
}
