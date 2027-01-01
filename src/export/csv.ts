import type { Offer } from "../schema.js";
import { clipProduct } from "../pipeline/product.js";
import { EXPORT_COLUMNS, type Row, validateRow } from "../pipeline/validate-offer.js";
import { trackingParams, withTracking } from "./tracking.js";

export const LABEL: Record<Offer["discount_type"], string> = {
  percent: "% off", amount: "amount off", up_to_percent: "up to % off",
  free_shipping: "free shipping", free_trial: "free trial", other: "other",
};

export interface BrandOut {
  brand: string; market: string; brand_type: string; categories: string[]; domain: string;
  affiliate_link: string; logo: string | null; about: string | null;
  /** Brand đã có trong DB của harness (đã chạy trước đó). Chỉ để báo cáo: không còn làm trống logo/about trong CSV. */
  existing?: boolean;
  aboutNew?: boolean; logoNew?: boolean;
  /** Trang chủ sau redirect; dùng làm target_url cho dòng code. */
  home?: string;
}

/** Trang chủ của brand: đường dẫn trống hoặc "/" (bỏ qua tham số utm và tham số theo dõi). */
export function isHomeUrl(url: string): boolean {
  try { const u = new URL(url); return u.pathname === "/" || u.pathname === ""; } catch { return false; }
}

/** target_url xuất ra file: rỗng khi là trang chủ hoặc không có tham số theo dõi, còn lại gắn tham số theo dõi. */
export function targetUrl(url: string | null, track: [string, string][]): string {
  if (!url || !track.length || isHomeUrl(url)) return "";
  return withTracking(url, track);
}

/** Đã xác minh: code áp được trong giỏ thử, hoặc deal thấy trên chính site brand (trang hoặc giá sản phẩm). */
export function isVerified(o: Pick<Offer, "kind" | "status" | "source">): boolean {
  if (o.kind === "code") return o.status === "cart_ok";
  return o.source === "brand_site" && o.status === "brand_display";
}

const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * Dòng CSV theo importer của coupon-aggregator (18 cột). logo chỉ ở dòng đầu của brand, about chỉ ở dòng đầu của
 * brand + market, luôn điền kể cả brand harness đã chạy trước đó: "đã có trong DB của harness" không có nghĩa là đã có
 * trong coupon-aggregator (lô Hermes 01/01/2027: 49/49 brand trống logo/about vì lý do này). Importer của coupon-aggregator
 * chỉ điền logo khi brand chưa có logo và about khi store chưa có about, nên gửi lại không ghi đè giá trị Long đã sửa. Luật target_url của Long (28/12/2026): chỉ điền khi có
 * tham số theo dõi lấy từ affiliate link và trang không phải trang chủ; dòng code để trống.
 */
export function toRows(items: { brand: BrandOut; offers: Offer[] }[]): { rows: Row[]; errors: { row: number; issues: string[] }[] } {
  const rows: Row[] = [];
  const seenBrand = new Set<string>(), seenStore = new Set<string>();
  for (const { brand: b, offers } of items) {
    const track = trackingParams(b.affiliate_link, b.domain);
    for (const o of offers) {
      const target = o.kind === "deal" ? targetUrl(o.target_url, track) : "";
      const firstBrand = !seenBrand.has(b.domain); seenBrand.add(b.domain);
      const storeKey = `${b.domain}|${b.market}`; const firstStore = !seenStore.has(storeKey); seenStore.add(storeKey);
      rows.push({
        brand: b.brand, market: b.market, brand_type: b.brand_type, categories: b.categories.slice(0, 1).join("|"), domain: b.domain,
        affiliate_link: b.affiliate_link, logo: firstBrand ? b.logo ?? "" : "", about: firstStore ? b.about ?? "" : "",
        kind: o.kind, code: o.kind === "code" ? o.code ?? "" : "", target_url: target,
        discount_type: LABEL[o.discount_type], value: o.value === null ? "" : String(o.value),
        min_order: o.min_order === null ? "" : String(o.min_order), product: clipProduct(o.product) ?? "", title: o.title, ends: o.ends ?? "",
        exclusive: o.kind === "code" ? (o.exclusive ? "yes" : "no") : "",
        Verified: isVerified(o) ? "Y" : "",
      });
    }
  }
  const errors = rows.map((r, i) => ({ row: i + 2, issues: validateRow(r) })).filter(x => x.issues.length);
  return { rows, errors };
}

export function toCsv(rows: Row[]): string {
  return [EXPORT_COLUMNS.join(","), ...rows.map(r => EXPORT_COLUMNS.map(c => cell(r[c] ?? "")).join(","))].join("\n") + "\n";
}
