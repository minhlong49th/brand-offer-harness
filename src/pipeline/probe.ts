import * as cheerio from "cheerio";
import type { CheerioAPI } from "cheerio";
import type { CookieJar } from "tough-cookie";
import { get as httpGet } from "../net/http.js";
import type { GetOptions } from "../net/http.js";

export type Platform = "shopify" | "woocommerce" | "bigcommerce" | "magento" | "other";

export interface Probe {
  domain: string;
  home: string;            // URL trang chủ sau redirect
  status: number;
  platform: Platform;
  currency: string | null;          // tiền tệ gốc của store, không theo IP
  presentmentCurrency: string | null; // tiền tệ trang hiển thị cho người gọi
  shopName: string | null;
  lang: string | null;
  html: string;
  $: CheerioAPI;
  jsonld: unknown[];
  navHrefs: string;
  text: string;
  productCount: number | null;
}

export type Fetcher = (url: string, opts?: GetOptions) => Promise<Response>;

export function readJsonLd($: CheerioAPI): unknown[] {
  const out: unknown[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const v = JSON.parse($(el).text());
      const items = Array.isArray(v) ? v : v?.["@graph"] ? v["@graph"] : [v];
      out.push(...items);
    } catch { /* JSON-LD hỏng thì bỏ qua */ }
  });
  return out;
}

const typeOf = (x: unknown): string[] => {
  const t = (x as { "@type"?: unknown })?.["@type"];
  return Array.isArray(t) ? t.map(String) : t ? [String(t)] : [];
};
export const isProductLd = (x: unknown) => typeOf(x).includes("Product");

function currencyFromJsonLd(ld: unknown[]): string | null {
  for (const x of ld) {
    const offers = (x as { offers?: unknown }).offers;
    const list = Array.isArray(offers) ? offers : offers ? [offers] : [];
    for (const o of list) {
      const c = (o as { priceCurrency?: unknown }).priceCurrency;
      if (typeof c === "string" && /^[A-Z]{3}$/.test(c)) return c;
    }
  }
  return null;
}

/**
 * Shopify.currency.active là tiền tệ hiển thị theo IP người gọi; chỉ khi rate là 1 thì nó mới là tiền tệ gốc của store.
 * meta.json.currency luôn là tiền tệ gốc nên được ưu tiên.
 */
/** Tiền tệ trong thẻ meta og:price:currency, product:price:currency hoặc itemprop="priceCurrency" (site không phải Shopify, Woo). */
function metaCurrency($: CheerioAPI): string | null {
  const v = $('meta[property="og:price:currency"], meta[property="product:price:currency"], [itemprop="priceCurrency"]').first();
  const c = (v.attr("content") ?? v.text() ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(c) ? c : null;
}

function shopifyFromHtml(html: string): { baseCurrency: string | null; presentment: string | null } | null {
  if (!/cdn\.shopify\.com|Shopify\.shop\s*=|myshopify\.com/.test(html)) return null;
  const block = html.match(/Shopify\.currency\s*=\s*(\{[^}]*\})/)?.[1] ?? "";
  const active = block.match(/"active"\s*:\s*"([A-Z]{3})"/)?.[1] ?? null;
  const rate = Number(block.match(/"rate"\s*:\s*"?([0-9.]+)"?/)?.[1] ?? NaN);
  return { presentment: active, baseCurrency: rate === 1 ? active : null };
}

function visibleText($: CheerioAPI): string {
  const promo = $('[class*="announcement"], [class*="promo"], [class*="banner"], [class*="marquee"]')
    .map((_, el) => $(el).text()).get().join(" ");
  const c = $.root().clone();
  c.find("script, style, noscript, template").remove();
  return `${promo} ${c.text()}`.replace(/\s+/g, " ").trim();
}

async function tryJson(fetcher: Fetcher, url: string, jar: CookieJar): Promise<any | null> {
  try {
    const res = await fetcher(url, { jar, accept: "application/json" });
    if (!res.ok) return null;
    const body = await res.text();
    return body.trimStart().startsWith("{") || body.trimStart().startsWith("[") ? JSON.parse(body) : null;
  } catch { return null; }
}

/** Nhận diện nền tảng, tiền tệ và dữ liệu có cấu trúc của trang chủ. Chỉ gửi GET tới domain của brand. */
export async function probe(domain: string, jar: CookieJar, fetcher: Fetcher = httpGet): Promise<Probe> {
  const base = `https://${domain}`;
  const res = await fetcher(`${base}/`, { jar, accept: "text/html" });
  const html = await res.text();
  const $ = cheerio.load(html);
  const jsonld = readJsonLd($);
  const lang = $("html").attr("lang")?.toLowerCase() ?? null;
  const navHrefs = $("header a, nav a, footer a").map((_, a) => $(a).attr("href") ?? "").get().join(" ");
  const common = { domain, home: res.url || `${base}/`, status: res.status, lang, html, $, jsonld, navHrefs, text: visibleText($) };

  const shopHtml = shopifyFromHtml(html);
  const meta = shopHtml ? await tryJson(fetcher, `${base}/meta.json`, jar) : null;
  if (shopHtml || meta?.myshopify_domain) {
    const products = await tryJson(fetcher, `${base}/products.json?limit=250`, jar);
    return { ...common, platform: "shopify", currency: meta?.currency ?? shopHtml?.baseCurrency ?? null,
      presentmentCurrency: shopHtml?.presentment ?? null,
      shopName: meta?.name ?? null, productCount: Array.isArray(products?.products) ? products.products.length : null };
  }
  if (/wp-content|woocommerce/i.test(html)) {
    const woo = await tryJson(fetcher, `${base}/wp-json/wc/store/v1/products?per_page=20`, jar);
    // WordPress không có WooCommerce (không có dấu vết Woo trên trang, Store API không trả danh sách) không phải cửa hàng.
    // Trước đây mọi site WordPress đều bị gọi là woocommerce, nên site SaaS như adalysis, kalixhealth bị coi là đang bán hàng.
    if (/woocommerce/i.test(html) || Array.isArray(woo)) return { ...common, platform: "woocommerce", shopName: null, presentmentCurrency: null,
      currency: (Array.isArray(woo) ? woo[0]?.prices?.currency_code : null) ?? currencyFromJsonLd(jsonld) ?? metaCurrency($),
      productCount: Array.isArray(woo) ? woo.length : null };
  }
  const meta2 = metaCurrency($);
  const platform: Platform = /cdn\d*\.bigcommerce\.com|stencil-utils/.test(html) ? "bigcommerce"
    : /Magento_|mage\/cookies|requirejs-config/.test(html) ? "magento" : "other";
  return { ...common, platform, currency: currencyFromJsonLd(jsonld) ?? meta2, presentmentCurrency: null, shopName: null, productCount: null };
}
