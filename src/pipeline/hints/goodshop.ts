import * as cheerio from "cheerio";
import type { Candidate } from "../../schema.js";

type DiscountType = Candidate["discount_type"];

/** Trang của một store trên Goodshop: dạng /coupons/<domain>, đã thấy ngày 27/12/2026. */
export const goodshopUrl = (domain: string) => `https://www.goodshop.com/coupons/${domain.replace(/^www\./, "")}`;

function discountOf(t: string): { discount_type: DiscountType; value: number | null } {
  let m = t.match(/up to\s+(\d{1,2})\s?%/i);
  if (m) return { discount_type: "up_to_percent", value: Number(m[1]) };
  m = t.match(/(\d{1,2})\s?%\s*(off|discount)/i);
  if (m) return { discount_type: "percent", value: Number(m[1]) };
  m = t.match(/[$£€]\s?(\d+(?:\.\d{2})?)\s*off/i);
  if (m) return { discount_type: "amount", value: Number(m[1]) };
  if (/free (shipping|delivery)/i.test(t)) return { discount_type: "free_shipping", value: null };
  return { discount_type: "other", value: null };
}

/**
 * Goodshop xếp cả code của store khác vào danh sách của một store (thấy ngày 27/12/2026 trên trang Sephora: "at jcpenney",
 * "at bodybuilding.com", cùng data-merchant-id). Trang không có trường nào nói offer thuộc store nào, nên lọc theo chữ:
 * bỏ offer nhắc store hay domain khác, và offer nhắc năm đã qua.
 */
export function foreignOffer(text: string, brand: string, domain: string, today: string): string | null {
  const t = text.toLowerCase();
  const root = domain.replace(/^www\./, "").split(".")[0]!.toLowerCase();
  const names = [brand.toLowerCase(), root].filter(x => x.length >= 3);
  const mine = (x: string) => names.some(n => x.replace(/[^a-z0-9]/g, "").includes(n.replace(/[^a-z0-9]/g, "")));
  for (const m of t.matchAll(/\b[a-z0-9-]+\.(?:com|net|org|co|io|shop|store|us|ca|au|uk)(?:\.[a-z]{2})?\b/g))
    if (!mine(m[0])) return `other domain ${m[0]}`;
  const at = t.match(/\bat\s+([a-z0-9][a-z0-9.'& -]{1,40}?)(?=[,.;:!)]|\s+(?:with|on|for|when|through|until|and|-|—)|$)/);
  if (at && !mine(at[1]!) && !/^(checkout|check out|sign ?up|purchase|the register|least|any|all|select|regular)/.test(at[1]!.trim()))
    return `other store "${at[1]!.trim()}"`;
  const year = Number(today.slice(0, 4));
  for (const m of t.matchAll(/\b(20\d{2})\b/g)) if (Number(m[1]) < year) return `old year ${m[1]}`;
  return null;
}

const CODE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/;

interface LdOffer { code: string; text: string; ends: string | null }

/** Đi qua mọi object trong JSON-LD, lấy object có discountCode (schema.org). */
function walk(v: unknown, out: LdOffer[]) {
  if (Array.isArray(v)) { for (const x of v) walk(x, out); return; }
  if (!v || typeof v !== "object") return;
  const o = v as Record<string, unknown>;
  if (typeof o.discountCode === "string" && CODE_TOKEN.test(o.discountCode.trim())) {
    const text = [o.name, o.description].filter(x => typeof x === "string").join(" — ").replace(/\s+/g, " ").trim();
    const vt = typeof o.validThrough === "string" ? o.validThrough.slice(0, 10) : null;
    out.push({ code: o.discountCode.trim(), text, ends: vt && /^\d{4}-\d{2}-\d{2}$/.test(vt) ? vt : null });
  }
  for (const x of Object.values(o)) if (x && typeof x === "object") walk(x, out);
}

/**
 * Code trên trang Goodshop của một store, lấy từ dữ liệu có cấu trúc JSON-LD (trường discountCode). Không bấm nút,
 * không mở link "Get code". Ra hint_only: phải qua thử giỏ mới được đăng. Trang không có JSON-LD nào thì trả rỗng.
 */
export function parseGoodshop(url: string, html: string, today = new Date().toISOString().slice(0, 10),
  store?: { brand: string; domain: string }, dropped: string[] = []): Candidate[] {
  const $ = cheerio.load(html);
  const found: LdOffer[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try { walk(JSON.parse($(el).contents().text()), found); } catch { /* một khối JSON-LD hỏng thì bỏ khối đó */ }
  });
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const f of found) {
    const key = f.code.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (f.ends && f.ends < today) continue;
    if (/\b(expired|no longer valid)\b/i.test(f.text)) continue;
    const foreign = store ? foreignOffer(f.text, store.brand, store.domain, today) : null;
    if (foreign) { dropped.push(`${f.code} (${foreign})`); continue; }
    const quote = `${f.text}${f.text ? " — " : ""}code ${f.code}`.slice(0, 400);
    out.push({
      kind: "code", code: f.code, ...discountOf(f.text),
      min_order: (() => { const m = f.text.match(/(?:orders?|purchases?|spend)\s+(?:of\s+|over\s+)?[$£€](\d+)/i) ?? f.text.match(/[$£€](\d+)\+?\s+(?:order|purchase)/i); return m ? Number(m[1]) : null; })(),
      product: null, first_order_only: /first (order|purchase)|new customers?/i.test(f.text), ends: f.ends,
      target_url: null, source: "goodshop", status: "hint_only",
      evidence: { url, quote, fetched_at: new Date().toISOString() },
    });
  }
  return out;
}
