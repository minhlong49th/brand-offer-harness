import { CookieJar } from "tough-cookie";
import type { Candidate } from "../schema.js";
import { get as httpGet } from "../net/http.js";
import { probe, type Fetcher } from "../pipeline/probe.js";
import { productDiscount } from "../pipeline/price-deals.js";
import { blockLines } from "../pipeline/recheck.js";
import { verifyAll } from "../pipeline/verify/index.js";
import type { CodeCheck } from "../pipeline/verify/types.js";
import type { ListedOffer } from "./read.js";

/**
 * Trạng thái ghi vào file kết quả.
 * valid: code áp được trong giỏ, hoặc deal còn trên trang. invalid: giỏ từ chối code.
 * expired: quá ngày hết hạn, hoặc trang ghi đã hết hạn. not_found: trang của deal không còn (404, 410, hay bị chuyển về trang chủ).
 * not_on_page: trang còn nhưng không thấy mức giảm của deal. untested: không thử được (cần trình duyệt, chỉ thử ở checkout, ...).
 * blocked: store trả 403, 429 hoặc trang kiểm tra bot; harness dừng store đó, không thử vượt. error: lỗi kỹ thuật.
 */
export type ListStatus = "valid" | "invalid" | "expired" | "not_found" | "not_on_page" | "untested" | "blocked" | "error";
export interface ListResult { row: number; status: ListStatus; detail: string }

const EXPIRED = /(expired|no longer valid|no longer available|has ended|offer ended|sold out)/i;

function codeResult(k: CodeCheck | undefined, brandStatus?: string): { status: ListStatus; detail: string } {
  if (brandStatus === "coupons_disabled") return { status: "invalid", detail: "store has discount codes turned off" };
  if (!k) return { status: "untested", detail: "not tested" };
  if (k.result === "cart_ok") {
    const v = k.valueType === "percentage" ? `${k.value}%` : k.value != null ? `${k.value} ${k.currency ?? ""}`.trim() : "";
    const tot = k.totalBefore != null && k.totalAfter != null ? `, cart ${k.totalBefore} -> ${k.totalAfter} ${k.currency ?? ""}`.trimEnd() : "";
    return { status: "valid", detail: `applied in cart${v ? ` (${v})` : ""}${tot}` };
  }
  if (k.result === "cart_failed") return { status: "invalid", detail: `cart rejected the code${k.message ? `: ${k.message.slice(0, 120)}` : ""}` };
  if (k.reason === "blocked") return { status: "blocked", detail: `store blocked the cart test (${k.message?.slice(0, 80) ?? "403/429/bot check"})` };
  if (k.reason === "error") return { status: "error", detail: (k.message ?? "error").slice(0, 160) };
  return { status: "untested", detail: k.reason ?? "unverifiable" };
}

/** Mẫu chữ cần thấy trên trang cho mức giảm của deal. */
function valuePatterns(o: ListedOffer): RegExp[] {
  const t = `${o.discount_type} ${o.title}`.toLowerCase();
  const v = o.value;
  if (/free (shipping|delivery)/.test(t) && v === null) return [/free (shipping|delivery)/i];
  if (/free trial/.test(t) && v === null) return [/free trial/i];
  if (v === null) return [];
  const n = String(v).replace(/\.0+$/, "").replace(".", "[.,]");
  if (/amount|\$|£|€|off/.test(t) && !/%/.test(t)) return [new RegExp(`(\\$|£|€|a\\$|c\\$|usd|gbp|eur|aud|cad)\\s?${n}\\b`, "i"), new RegExp(`\\b${n}\\s?(\\$|£|€|usd|gbp|eur|aud|cad)`, "i")];
  return [new RegExp(`\\b${n}\\s?%`, "i")];
}

/** Deal Shopify trỏ tới một collection: đọc products.json, mức giảm lớn nhất từ compare_at_price phải đạt mức của deal. */
async function shopifyCollectionMax(url: URL, fetcher: Fetcher): Promise<number | null> {
  const m = url.pathname.match(/^\/collections\/([^/]+)\/?$/);
  if (!m) return null;
  try {
    const r = await fetcher(`${url.origin}/collections/${m[1]}/products.json?limit=250`, { accept: "application/json" });
    if (!r.ok) return null;
    const j: any = await r.json();
    let max = 0;
    for (const p of j.products ?? []) { const d = productDiscount(p); if (d) max = Math.max(max, d.max); }
    return max;
  } catch { return null; }
}

async function checkDeal(o: ListedOffer, fetcher: Fetcher, platform: string | null, today: string): Promise<{ status: ListStatus; detail: string }> {
  if (o.ends && o.ends < today) return { status: "expired", detail: `end date ${o.ends} has passed` };
  const target = o.target_url ?? (o.domain ? `https://${o.domain}/` : null);
  if (!target) return { status: "error", detail: "no target_url or domain" };
  let url: URL;
  try { url = new URL(target); } catch { return { status: "error", detail: "target_url is not a valid URL" }; }
  // Danh sách có thể đến từ MCP (agent), nên chỉ đọc trang trên chính domain của store, bằng https.
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const dom = (o.domain ?? "").toLowerCase().replace(/^www\./, "");
  if (url.protocol !== "https:" || !dom || (host !== dom && !host.endsWith(`.${dom}`)))
    return { status: "error", detail: "target_url is not an https page on the store's domain" };
  let res: Response;
  try { res = await fetcher(url.href, { accept: "text/html" }); }
  catch (e) { return { status: "error", detail: `could not load the page: ${String(e).slice(0, 120)}` }; }
  if (res.status === 403 || res.status === 429) return { status: "blocked", detail: `page returned HTTP ${res.status}` };
  if (res.status === 404 || res.status === 410) return { status: "not_found", detail: `page returned HTTP ${res.status}` };
  if (res.status >= 400) return { status: "error", detail: `page returned HTTP ${res.status}` };
  const finalUrl = new URL(res.url || url.href);
  if (url.pathname.length > 1 && (finalUrl.pathname === "/" || finalUrl.pathname === "")) return { status: "not_found", detail: "page now redirects to the home page" };
  const html = await res.text();
  if (/(just a moment|cf-chl|px-captcha|verify you are human|captcha-delivery)/i.test(html.slice(0, 5000))) return { status: "blocked", detail: "bot check page" };
  const lines = blockLines(html);
  const pats = valuePatterns(o);
  if (!pats.length) return { status: "valid", detail: "page is up; no discount value to compare" };
  const hits = lines.filter(l => pats.some(p => p.test(l)));
  if (hits.length) {
    if (hits.every(l => EXPIRED.test(l))) return { status: "expired", detail: `page says it ended: "${hits[0]!.slice(0, 100)}"` };
    return { status: "valid", detail: `found on page: "${hits[0]!.slice(0, 100)}"` };
  }
  if (platform === "shopify" && o.value !== null) {
    const max = await shopifyCollectionMax(finalUrl, fetcher);
    if (max !== null) return max >= Math.floor(o.value)
      ? { status: "valid", detail: `products on this collection are up to ${max}% off` }
      : { status: "not_on_page", detail: max ? `products are only up to ${max}% off now` : "no products are on sale now" };
  }
  return { status: "not_on_page", detail: "page is up but the discount is not on it" };
}

/** Kiểm từng offer của danh sách: code thử trong giỏ (Shopify, WooCommerce), deal đọc lại trang. Mỗi store probe một lần. */
export async function verifyList(offers: ListedOffer[], opts: { fetcher?: Fetcher; today?: string; gapMs?: number;
  sleep?: (ms: number) => Promise<void>; onStore?: (d: string, i: number, n: number) => void } = {})
  : Promise<ListResult[]> {
  const fetcher = opts.fetcher ?? httpGet;
  const gap = opts.gapMs ?? (opts.fetcher ? 0 : 4000); // 3–5 giây giữa hai trang của cùng store
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const out: ListResult[] = [];
  const byDomain = new Map<string, ListedOffer[]>();
  for (const o of offers) {
    if (!o.domain) { out.push({ row: o.row, status: "error", detail: "no domain" }); continue; }
    byDomain.set(o.domain, [...(byDomain.get(o.domain) ?? []), o]);
  }
  let i = 0;
  for (const [domain, list] of byDomain) {
    opts.onStore?.(domain, ++i, byDomain.size);
    let platform: string | null = null;
    try { platform = (await probe(domain, new CookieJar(), fetcher)).platform; } catch { platform = null; }

    const codes = list.filter(o => o.kind === "code" && o.code);
    for (const o of list.filter(o => o.kind === "code" && !o.code)) out.push({ row: o.row, status: "error", detail: "code offer without a code" });
    const live = codes.filter(o => !(o.ends && o.ends < today));
    for (const o of codes.filter(o => o.ends && o.ends < today)) out.push({ row: o.row, status: "expired", detail: `end date ${o.ends} has passed` });
    if (live.length) {
      if (!platform) for (const o of live) out.push({ row: o.row, status: "error", detail: "store home page could not be loaded" });
      else {
        const market = live.find(o => o.market)?.market ?? null;
        const cands = live.map(o => ({
          kind: "code", code: o.code, discount_type: "other", value: o.value, min_order: o.min_order, product: o.product,
          first_order_only: /first order|new customer|first purchase/i.test(o.title), ends: o.ends, target_url: null,
          source: "brand_site", evidence: { url: `https://${domain}/`, quote: o.code!, fetched_at: new Date().toISOString() }, status: "unverifiable",
        })) as Candidate[];
        try {
          const { outcome } = await verifyAll(domain, platform as any, market, cands, fetcher);
          const byCode = new Map(outcome.checks.map(k => [k.code.toUpperCase(), k] as const));
          for (const o of live) {
            const r = codeResult(byCode.get(o.code!.toUpperCase()), outcome.brandStatus);
            if (r.status === "untested" && r.detail === "needs_browser") r.detail = `cart test needs a browser on ${platform}`;
            out.push({ row: o.row, ...r });
          }
        } catch (e) {
          for (const o of live) out.push({ row: o.row, status: "error", detail: String(e).slice(0, 160) });
        }
      }
    }
    let blocked = false;
    for (const o of list.filter(o => o.kind === "deal")) {
      if (blocked) { out.push({ row: o.row, status: "blocked", detail: "store blocked an earlier page in this run" }); continue; }
      if (gap) await sleep(gap);
      const r = await checkDeal(o, fetcher, platform, today);
      if (r.status === "blocked") blocked = true;
      out.push({ row: o.row, ...r });
    }
  }
  return out.sort((a, b) => a.row - b.row);
}
