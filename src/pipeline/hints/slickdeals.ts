import * as cheerio from "cheerio";
import type { Candidate } from "../../schema.js";
import { foreignOffer } from "./goodshop.js";

type DiscountType = Candidate["discount_type"];

/** RSS tìm deal của Slickdeals. Tham số phải là q= (search= trả feed rỗng), mỗi lần 25 item, không cần key. */
export const slickdealsUrl = (query: string) =>
  `https://slickdeals.net/newsearch.php?q=${encodeURIComponent(query)}&searcharea=deals&rss=1`;

const STOP = new Set(["OFF", "FREE", "AND", "THE", "FOR", "WITH", "AT", "CHECKOUT", "CODE", "CODES", "PROMO", "COUPON",
  "SHIPPING", "SALE", "ORDER", "ORDERS", "NEW", "ALL", "ITEMS", "ITEM", "SITEWIDE", "EXTRA", "SAVE", "YMMV", "TARGETED",
  "APPLIED", "REQUIRED", "NEEDED", "BELOW", "ABOVE", "ONLY", "PLUS", "MEMBERS", "AUTOMATICALLY", "AUTO", "CART", "NONE", "N/A"]);

const CODE_RE = /(?:promo\s*code|coupon\s*code|discount\s*code|code|coupon)\s*[:\-]?\s*\*{0,2}["“']?([A-Z0-9][A-Z0-9-]{2,19})\b/g;

/** Mã trong mô tả của một bài Slickdeals. Chỉ nhận chữ in hoa và số, có ít nhất một chữ cái, bỏ từ dừng. */
export function codesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(CODE_RE)) {
    const c = m[1]!;
    if (STOP.has(c) || !/[A-Z]/.test(c) || /^\d+$/.test(c)) continue;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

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

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Bài trong RSS Slickdeals của một store. RSS trả lẫn deal của store khác, nên chỉ giữ bài có tên brand hoặc domain trong
 * title hoặc mô tả, bỏ bài cũ hơn maxAgeDays, và bỏ bài mà title nói là của store khác (ví dụ mã của GiftCards.com
 * khi mua gift card Sephora). Mã ra code hint_only (phải qua thử giỏ); bài không có mã ra deal hint_only.
 */
export function parseSlickdeals(xml: string, store: { brand: string; domain: string }, opts: { now?: Date; maxAgeDays?: number } = {},
  dropped: string[] = []): Candidate[] {
  const now = opts.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const maxAge = (opts.maxAgeDays ?? 30) * 86400 * 1000;
  const $ = cheerio.load(xml, { xml: true });
  const root = store.domain.replace(/^www\./, "").split(".")[0]!;
  const names = [squash(store.brand), squash(root)].filter(n => n.length >= 3);
  const out: Candidate[] = [];
  const seen = new Set<string>();
  $("item").each((_, el) => {
    const title = $(el).find("title").first().text().replace(/\s+/g, " ").trim();
    const link = $(el).find("link").first().text().trim();
    const desc = cheerio.load(`<div>${$(el).find("description").first().text()}</div>`)("div").text().replace(/\s+/g, " ").trim();
    const pub = Date.parse($(el).find("pubDate").first().text());
    if (!title || !/^https:\/\/slickdeals\.net\//.test(link)) return;
    if (!names.some(n => squash(`${title} ${desc}`).includes(n))) return;
    if (Number.isFinite(pub) && now.getTime() - pub > maxAge) { dropped.push(`${title.slice(0, 60)} (older than ${opts.maxAgeDays ?? 30} days)`); return; }
    const foreign = foreignOffer(title, store.brand, store.domain, today);
    if (foreign) { dropped.push(`${title.slice(0, 60)} (${foreign})`); return; }
    const fetched_at = now.toISOString();
    const text = `${title} — ${desc}`;
    const base = {
      ...discountOf(title) , min_order: (() => { const m = text.match(/(?:orders?|purchases?|spend)\s+(?:of\s+|over\s+)?[$£€](\d+)/i) ?? text.match(/[$£€](\d+)\+?\s+(?:order|purchase)/i); return m ? Number(m[1]) : null; })(),
      product: null, first_order_only: /first (order|purchase)|new customers?/i.test(text), ends: null,
      target_url: null, source: "slickdeals" as const, status: "hint_only" as const,
    };
    if (base.discount_type === "other") Object.assign(base, discountOf(desc));
    const codes = codesIn(`${title} ${desc}`);
    for (const code of codes) {
      if (seen.has(code)) continue;
      seen.add(code);
      out.push({ kind: "code", code, ...base, evidence: { url: link, quote: `${text}`.slice(0, 400), fetched_at } });
    }
    if (!codes.length) {
      const key = `deal|${base.discount_type}|${base.value}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ kind: "deal", code: null, ...base, evidence: { url: link, quote: text.slice(0, 400), fetched_at } });
    }
  });
  return out;
}
