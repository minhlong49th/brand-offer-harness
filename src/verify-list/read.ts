import { parseCsv } from "./csv.js";
import { registrable, resolveLink } from "../pipeline/resolve-link.js";

/** Một offer cần kiểm, đọc từ CSV 18 cột của importer hoặc file xuất từ NocoDB / Google Sheet. */
export interface ListedOffer {
  row: number;                  // số dòng trong file, tính cả dòng tiêu đề
  domain: string | null;
  market: string | null;
  kind: "code" | "deal";
  code: string | null;
  target_url: string | null;
  discount_type: string;        // nhãn như trong importer: "% off", "amount off", ... hoặc chữ tự do
  value: number | null;
  min_order: number | null;
  product: string | null;
  title: string;
  ends: string | null;
  cells: string[];              // nguyên dòng gốc để ghi lại vào file kết quả
}

/** Tên cột chấp nhận cho mỗi trường (so sánh chữ thường, bỏ khoảng trắng, gạch dưới và gạch ngang). */
const ALIASES: Record<string, string[]> = {
  domain: ["domain", "store", "storedomain", "website", "site", "brandurl", "storeurl", "brandwebsite"],
  market: ["market", "country", "region"],
  kind: ["kind", "type", "offertype", "offerkind"],
  code: ["code", "coupon", "couponcode", "promocode", "discountcode", "voucher"],
  target_url: ["targeturl", "target", "dealurl", "landingurl", "landingpage", "offerurl", "url", "link", "pageurl"],
  discount_type: ["discounttype", "discountkind"],
  value: ["value", "discount", "discountvalue", "amount", "percent", "percentage"],
  min_order: ["minorder", "minimum", "minimumorder", "minspend"],
  product: ["product", "products", "appliesto"],
  title: ["title", "name", "offer", "offertitle", "description", "headline"],
  ends: ["ends", "end", "enddate", "expiry", "expires", "expiration", "expirationdate", "validuntil"],
  affiliate_link: ["affiliatelink", "affiliateurl", "trackinglink", "afflink"],
  brand: ["brand", "brandname", "storename"],
};
const key = (h: string) => h.toLowerCase().replace(/[\s_\-.]/g, "");

export interface ReadResult { header: string[]; offers: ListedOffer[]; problems: { row: number; issue: string }[]; mapped: Record<string, string> }

function num(v: string): number | null {
  const m = v.replace(/,/g, ".").match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function domainOf(u: string): string | null {
  try { return registrable(new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname); } catch { return null; }
}

function isoDate(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/); // dd/mm/yyyy như Sheet tiếng Việt
  if (m) return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** Đọc danh sách offer; cột nhận theo tên (xem ALIASES), nên CSV 18 cột của importer và file xuất từ NocoDB, Sheet đều dùng được. */
export function readOffers(text: string): ReadResult {
  const rows = parseCsv(text);
  if (!rows.length) return { header: [], offers: [], problems: [{ row: 1, issue: "empty file" }], mapped: {} };
  const header = rows[0]!.map(h => h.trim());
  const idx: Record<string, number> = {};
  const mapped: Record<string, string> = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const i = header.findIndex(h => names.includes(key(h)));
    if (i >= 0) { idx[field] = i; mapped[field] = header[i]!; }
  }
  const get = (r: string[], f: string) => (idx[f] === undefined ? "" : (r[idx[f]!] ?? "").trim());
  const offers: ListedOffer[] = [];
  const problems: { row: number; issue: string }[] = [];
  rows.slice(1).forEach((r, n) => {
    const row = n + 2;
    const code = get(r, "code") || null;
    const kindRaw = get(r, "kind").toLowerCase();
    const kind: "code" | "deal" = kindRaw.includes("deal") || kindRaw.includes("sale") ? "deal"
      : kindRaw.includes("code") || kindRaw.includes("coupon") ? "code" : code ? "code" : "deal";
    const target = get(r, "target_url") || null;
    let domain = domainOf(get(r, "domain")) ;
    if (!domain && target) domain = domainOf(target);
    if (!domain && get(r, "affiliate_link")) {
      const res = resolveLink(get(r, "affiliate_link"));
      if (!("needs_domain" in res)) domain = res.domain;
    }
    if (!domain) problems.push({ row, issue: "no domain: add a domain, target_url or affiliate_link column" });
    if (kind === "code" && !code) problems.push({ row, issue: "code offer without a code" });
    offers.push({
      row, domain, market: get(r, "market").toUpperCase() || null, kind, code,
      target_url: target, discount_type: get(r, "discount_type"), value: num(get(r, "value")),
      min_order: num(get(r, "min_order")), product: get(r, "product") || null,
      title: get(r, "title"), ends: isoDate(get(r, "ends")), cells: r,
    });
  });
  return { header, offers, problems, mapped };
}
