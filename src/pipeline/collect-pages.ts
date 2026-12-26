import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import type { CookieJar } from "tough-cookie";
import type { Fetcher, Probe } from "./probe.js";

export type PageKind = "home" | "sale" | "shipping" | "policy" | "other";
export interface Page { url: string; kind: PageKind; text: string; sha256: string; jsRendered: boolean }

const SHOPIFY_PATHS = ["/collections/sale", "/policies/shipping-policy", "/pages/shipping"];
const LINK_HINT = /(sale|offer|promo|discount|deal|clearance|shipping|bundle|gift)/i;
const MAX_EXTRA_PAGES = 6;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function readable(html: string): string {
  const $ = cheerio.load(html);
  const promo = $('[class*="announcement"], [class*="promo"], [class*="banner"], [class*="marquee"]')
    .map((_, el) => $(el).text()).get().join(" ");
  $("script, style, noscript, template, svg").remove();
  return `${promo} ${$("body").text()}`.replace(/\s+/g, " ").trim();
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
  p.$("header a, nav a, footer a").each((_, a) => {
    const href = p.$(a).attr("href"); const text = p.$(a).text();
    if (!href || !(LINK_HINT.test(href) || LINK_HINT.test(text))) return;
    const u = sameSite(p.home, href);
    if (u && u !== p.home) urls.add(u);
  });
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
