import * as cheerio from "cheerio";
import type { Candidate } from "../../schema.js";
type DiscountType = Candidate["discount_type"];

export class LayoutError extends Error {
  constructor(site: string, url: string) { super(`${site}: page layout not recognised, parser needs updating (${url})`); }
}

export interface SiteRules { site: "tenereteam" | "hotdeals"; host: string; container: RegExp; code: RegExp }

const DISCOUNT = /(\d{1,2}\s?%\s*off|[$£€]\s?\d+(?:\.\d{2})?\s*off|free shipping|free delivery|buy one get one|bogo|\d{1,2}\s?% discount)/i;
const HIDDEN_CLASS = /(hidden|mask|blur|partial|reveal|obscure)/i;
const CODE_TOKEN = /^[A-Z0-9][A-Z0-9_-]{2,23}$/;
const NOT_CODE = /^(GET|SHOW|COPY|CODE|DEAL|SALE|OFF|FREE|SHIPPING|VERIFIED|EXCLUSIVE|NEW|HOT|USE|APPLY|PERCENT|SAVE)$/;

const isHidden = ($: cheerio.CheerioAPI, el: any): boolean => {
  for (let n = $(el); n.length; n = n.parent()) {
    const style = (n.attr("style") ?? "").replace(/\s/g, "").toLowerCase();
    if (n.attr("hidden") !== undefined || n.attr("aria-hidden") === "true" || style.includes("display:none") || style.includes("visibility:hidden")) return true;
    if (HIDDEN_CLASS.test(n.attr("class") ?? "")) return true;
    if (n.is("body")) break;
  }
  return false;
};

function discountOf(q: string): { discount_type: DiscountType; value: number | null } {
  let m = q.match(/up to\s+(\d{1,2})\s?%/i);
  if (m) return { discount_type: "up_to_percent", value: Number(m[1]) };
  m = q.match(/(\d{1,2})\s?%\s*(off|discount)/i);
  if (m) return { discount_type: "percent", value: Number(m[1]) };
  m = q.match(/[$£€]\s?(\d+(?:\.\d{2})?)\s*off/i);
  if (m) return { discount_type: "amount", value: Number(m[1]) };
  if (/free (shipping|delivery)/i.test(q)) return { discount_type: "free_shipping", value: null };
  return { discount_type: "other", value: null };
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
function endsOf(q: string): string | null {
  let m = q.match(/(?:expires?|ends?|valid (?:until|through))\s*:?\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i);
  if (m) { const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!; return `${y}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`; }
  m = q.match(/(?:expires?|ends?|valid (?:until|through))\s*:?\s*([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/i);
  if (m) { const i = MONTHS.indexOf(m[1]!.toLowerCase()); if (i >= 0) return `${m[3]}-${String(i + 1).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`; }
  return null;
}

/**
 * Lấy offer từ trang brand trên coupon site gợi ý. Chỉ lấy code đã hiện trong HTML; code ẩn sau nút "Show code" bị bỏ
 * và nút đó không bao giờ được bấm. Không thấy khối offer nào thì báo LayoutError thay vì trả danh sách rỗng.
 */
export function parseHintPage(rules: SiteRules, url: string, html: string, domain: string, today = new Date().toISOString().slice(0, 10)): Candidate[] {
  const $ = cheerio.load(html);
  const blocks = $("*").toArray().filter(el => rules.container.test($(el).attr("class") ?? "") && DISCOUNT.test($(el).text()));
  const inner = blocks.filter(el => !blocks.some(o => o !== el && $(el).find(o as never).length));
  if (!inner.length) throw new LayoutError(rules.site, url);
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const el of inner) {
    const quote = $(el).find("*").addBack().contents().toArray().filter(n => n.type === "text").map(n => $(n).text())
      .join(" ").replace(/\s+/g, " ").trim().slice(0, 400);
    if (/\b(expired|no longer (valid|available))\b/i.test(quote)) continue;
    const ends = endsOf(quote);
    if (ends && ends < today) continue;
    let code: string | null = null;
    $(el).find("*").each((_, c) => {
      if (code || !rules.code.test($(c).attr("class") ?? "") || isHidden($, c)) return;
      const t = $(c).clone().children().remove().end().text().trim();
      if (CODE_TOKEN.test(t) && !NOT_CODE.test(t) && !/\*/.test(t)) code = t;
    });
    if (!code) {
      const m = quote.match(/\b(?:[Cc]ode|[Cc]oupon)\s*:\s*([A-Z0-9][A-Z0-9_-]{2,23})\b/);
      if (m && !NOT_CODE.test(m[1]!)) code = m[1]!;
    }
    const d = discountOf(quote);
    const key = `${code ?? ""}|${d.discount_type}|${d.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      kind: code ? "code" : "deal", code, ...d,
      min_order: (() => { const m = quote.match(/(?:orders?|purchases?|spend)\s+(?:of\s+|over\s+|\$)?[$£€]?(\d+)\+?/i); return m ? Number(m[1]) : null; })(),
      product: null, first_order_only: /first (order|purchase)|new customers?/i.test(quote), ends,
      target_url: code ? null : `https://${domain}/`, source: rules.site, status: "hint_only",
      evidence: { url, quote, fetched_at: new Date().toISOString() },
    });
  }
  return out;
}
