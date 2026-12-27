import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import type { CookieJar } from "tough-cookie";
import type { Fetcher, Probe } from "./probe.js";

export type PageKind = "home" | "sale" | "shipping" | "policy" | "other";
export interface Page { url: string; kind: PageKind; text: string; sha256: string; jsRendered: boolean }

const SHOPIFY_PATHS = ["/collections/sale", "/policies/shipping-policy", "/pages/shipping"];
/** Trang hay có code đăng ký email, code khách mới, chương trình giảm giá; đoán sau cùng, trang 404 bỏ qua. */
const SHOPIFY_GUESSES = ["/pages/faq", "/pages/faqs", "/pages/promotions", "/pages/offers", "/pages/discounts"];
const LINK_HINT = /(sale|offer|promo|discount|deal|clearance|shipping|bundle|gift|coupon|code|faq|newsletter|subscribe|rewards|welcome|student|military)/i;
const MAX_EXTRA_PAGES = 10;
/** Thanh thông báo, popup đăng ký email và khung giảm giá: thường có code mà phần thân trang không nhắc tới. */
const PROMO_SELECTOR = [
  '[class*="announcement"]', '[class*="promo"]', '[class*="banner"]', '[class*="marquee"]', '[class*="ticker"]',
  '[class*="newsletter"]', '[id*="newsletter"]', '[class*="popup"]', '[id*="popup"]', '[class*="modal"]',
  '[class*="coupon"]', '[class*="discount"]', '[class*="klaviyo"]', '[class*="privy"]',
].join(", ");

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function readable(html: string): string {
  const $ = cheerio.load(html);
  const blockText = (el: Parameters<typeof $>[0]) => { const c = $(el).clone(); c.find("script, style, svg").remove(); c.find("br, p, div, li").append(" "); return c.text(); };
  const promo = $(PROMO_SELECTOR).map((_, el) => blockText(el)).get().join(" ");
  // Popup và drawer của theme Shopify hay nằm trong <template>, chữ trong đó không có trong $("body").text().
  const templ = $("template").map((_, el) => {
    const inner = $(el).html() ?? "";
    if (!/(off|code|discount|coupon|free shipping|sign up|subscribe)/i.test(inner)) return "";
    const t = cheerio.load(inner); t("script, style, svg").remove(); return t.root().text();
  }).get().join(" ");
  $("script, style, noscript, template, svg").remove();
  return `${promo} ${templ} ${$("body").text()}`.replace(/\s+/g, " ").trim();
}

/** Trang chỉ có khung, nội dung dựng bằng JS: ít chữ mà nhiều script. */
export function looksJsRendered(html: string): boolean {
  const text = readable(html);
  const scripts = (html.match(/<script\b/gi) ?? []).length;
  return text.length < 400 && scripts > 5;
}

export function guessKind(url: string): PageKind {
  if (/sale|clearance|offer|deal|promo|discount/i.test(url)) return "sale";
  if (/shipping|delivery/i.test(url)) return "shipping";
  if (/polic|terms|refund/i.test(url)) return "policy";
  return "other";
}

function sameSite(home: string, href: string): string | null {
  try {
    const h = new URL(home), u = new URL(href, home);
    const strip = (s: string) => s.replace(/^www\./, "");
    if (strip(u.hostname) !== strip(h.hostname)) return null;
    u.hash = ""; u.search = "";
    return u.href;
  } catch { return null; }
}

/** Trang chủ cộng tối đa 6 trang có khả năng chứa offer, cùng domain, bỏ query (không mang tham số affiliate). */
export async function collectPages(p: Pick<Probe, "home" | "platform" | "$" | "html">, jar: CookieJar, fetcher: Fetcher): Promise<Page[]> {
  const urls = new Set<string>();
  if (p.platform === "shopify") for (const x of SHOPIFY_PATHS) { const u = sameSite(p.home, x); if (u) urls.add(u); }
  p.$(`header a, nav a, footer a, ${PROMO_SELECTOR.split(", ").map(x => `${x} a`).join(", ")}`).each((_, a) => {
    const href = p.$(a).attr("href"); const text = p.$(a).text();
    if (!href || !(LINK_HINT.test(href) || LINK_HINT.test(text))) return;
    const u = sameSite(p.home, href);
    if (u && u !== p.home) urls.add(u);
  });
  if (p.platform === "shopify") for (const x of SHOPIFY_GUESSES) { const u = sameSite(p.home, x); if (u) urls.add(u); }
  const homeText = readable(p.html);
  const pages: Page[] = [{ url: p.home, kind: "home", text: homeText, sha256: sha256(homeText), jsRendered: looksJsRendered(p.html) }];
  for (const url of [...urls].slice(0, MAX_EXTRA_PAGES)) {
    try {
      const res = await fetcher(url, { jar, accept: "text/html" });
      if (!res.ok) { await res.body?.cancel().catch(() => undefined); continue; }
      const html = await res.text();
      const text = readable(html);
      // Trang dựng bằng JS được đánh dấu; Playwright thêm ở C5 qua BrowserDriver.
      pages.push({ url, kind: guessKind(url), text, sha256: sha256(text), jsRendered: looksJsRendered(html) });
    } catch { continue; }
  }
  return pages;
}
