import type { Probe } from "./probe.js";
import { isProductLd } from "./probe.js";

const CURRENCY_MARKET: Record<string, "US" | "UK" | "CA" | "AU"> = { USD: "US", GBP: "UK", CAD: "CA", AUD: "AU" };
export type MarketCode = "US" | "UK" | "CA" | "AU" | "DE" | "EU";

/** Market theo tiền tệ của store; EUR tách DE (tiếng Đức hoặc .de) và EU. null thì đưa vào review. */
export function decideMarket(currency: string | null, p: Pick<Probe, "lang" | "domain">): MarketCode | null {
  if (currency && CURRENCY_MARKET[currency]) return CURRENCY_MARKET[currency];
  if (currency === "EUR") return p.lang?.startsWith("de") || p.domain.endsWith(".de") ? "DE" : "EU";
  return null;
}

/**
 * Tiền tệ hiển thị có thể theo IP người gọi (Shopify Markets), nên đuôi domain quốc gia thắng tiền tệ lạ.
 * Trả về market và lý do để ghi vào evidence.
 */
export function decideMarketWithDomain(currency: string | null, p: Pick<Probe, "lang" | "domain"> & Partial<Pick<Probe, "text" | "html" | "jsonld">>): { market: MarketCode | null; reason: string } {
  const tld = p.domain.split(".").slice(-2).join(".");
  const byTld: Record<string, MarketCode> = { "co.uk": "UK", "uk": "UK", "com.au": "AU", "au": "AU", "ca": "CA", "de": "DE" };
  const last = p.domain.split(".").pop() ?? "";
  const fromTld = byTld[tld] ?? byTld[last];
  const fromCur = decideMarket(currency, p);
  if (fromTld && fromCur && fromTld !== fromCur) return { market: fromTld, reason: `domain ${p.domain} over currency ${currency}` };
  if (fromCur) return { market: fromCur, reason: `currency ${currency}` };
  if (fromTld) return { market: fromTld, reason: `domain ${p.domain}` };
  // .eu và đuôi nước dùng euro: chỉ dùng khi không đọc được tiền tệ (lô 8: erotouch.eu không có tiền tệ nào). Không thắng tiền tệ.
  if (EURO_TLD.has(last)) return { market: "EU", reason: `domain ${p.domain}` };
  const g = guessMarket(p);
  if (g) return { market: g.market, reason: `guessed: ${g.reason}` };
  return { market: null, reason: `unknown currency ${currency ?? "none"}` };
}

/** Đuôi .eu và đuôi các nước dùng euro (trừ .de, đã là DE). */
export const EURO_TLD = new Set(["eu", "at", "be", "cy", "ee", "es", "fi", "fr", "gr", "hr", "ie", "it", "lt", "lu", "lv", "mt", "nl", "pt", "si", "sk"]);

/** Đuôi 2 chữ thường dùng như tên miền chung, không cho biết nước (.io, .ai, .co...). */
export const GENERIC_CC = new Set(["io", "ai", "co", "me", "tv", "cc", "gg", "ly", "so", "to", "fm", "sh", "ws", "la", "vc", "us", "app"]);

/** Domain có đuôi nước nằm ngoài market của coupon-aggregator (.se, .pk, .in...): model không được đoán market cho site này. */
export function foreignCcTld(domain: string): boolean {
  const parts = domain.toLowerCase().split(".");
  const last = parts.pop() ?? "";
  if (last.length !== 2 || GENERIC_CC.has(last) || EURO_TLD.has(last)) return false;
  return !["uk", "au", "ca", "de"].includes(last);
}

const COUNTRY: Record<string, MarketCode> = { us: "US", usa: "US", "united states": "US", "united states of america": "US",
  gb: "UK", uk: "UK", "united kingdom": "UK", "great britain": "UK", england: "UK", au: "AU", australia: "AU",
  ca: "CA", canada: "CA", de: "DE", germany: "DE", deutschland: "DE" };

function ldCountries(v: unknown, out: string[], depth = 0) {
  if (depth > 8 || !v || typeof v !== "object") return;
  if (Array.isArray(v)) { for (const x of v) ldCountries(x, out, depth + 1); return; }
  const o = v as Record<string, unknown>;
  const c = o.addressCountry;
  if (typeof c === "string") out.push(c.trim().toLowerCase());
  else if (c && typeof c === "object" && typeof (c as { name?: unknown }).name === "string") out.push(String((c as { name: string }).name).toLowerCase());
  for (const x of Object.values(o)) if (x && typeof x === "object") ldCountries(x, out, depth + 1);
}

/**
 * Đoán market khi không có tiền tệ và đuôi domain (thường là store .com không phải Shopify, hay Shopify đọc từ IP nước khác).
 * Cộng điểm: quốc gia trong địa chỉ JSON-LD (3), vùng trong lang như en-US (3), câu shipping "within the US" (2),
 * số điện thoại +1, +44, +61 (1). Cần từ 2 điểm và không hòa. Không đủ thì domain .com tiếng Anh có giá "$" mà không có
 * £ hay € được đoán là US. Kết quả luôn ghi "guessed" để brand vào hàng duyệt.
 */
export function guessMarket(p: { lang: string | null; domain: string; text?: string; html?: string; jsonld?: unknown[] })
  : { market: MarketCode; reason: string } | null {
  const score = new Map<MarketCode, number>();
  const why = new Map<MarketCode, string[]>();
  const add = (m: MarketCode | undefined, n: number, r: string) => {
    if (!m) return;
    score.set(m, (score.get(m) ?? 0) + n);
    why.set(m, [...(why.get(m) ?? []), r]);
  };
  const countries: string[] = [];
  ldCountries(p.jsonld ?? [], countries);
  for (const c of new Set(countries)) add(COUNTRY[c], 3, `address ${c}`);
  const region = p.lang?.toLowerCase().match(/^([a-z]{2})[-_]([a-z]{2})$/);
  if (region) add(region[1] === "de" ? "DE" : ({ us: "US", gb: "UK", au: "AU", ca: "CA" } as Record<string, MarketCode>)[region[2]!], 3, `lang ${p.lang}`);
  else if (p.lang?.toLowerCase().startsWith("de")) add("DE", 3, `lang ${p.lang}`);
  const text = (p.text ?? "").slice(0, 200_000);
  const ship = (re: RegExp, m: MarketCode, r: string) => { if (re.test(text)) add(m, 2, r); };
  ship(/\b(ships?|shipping|delivery|deliver)\b[^.]{0,50}\b(within|to|across|in|throughout)\s+(the\s+)?(us|u\.s\.|usa|united states|contiguous|lower 48)\b/i, "US", "ships within the US");
  ship(/\b(free\s+)?(us|usa|u\.s\.)\s+shipping\b/i, "US", "US shipping");
  ship(/\b(ships?|shipping|delivery|deliver)\b[^.]{0,50}\b(within|to|across|in|throughout)\s+(the\s+)?(uk|united kingdom|mainland uk)\b|\buk delivery\b/i, "UK", "UK delivery");
  ship(/\b(ships?|shipping|delivery|deliver)\b[^.]{0,50}\b(within|to|across|in|throughout)\s+australia\b|\baustralia[- ]wide\b/i, "AU", "ships within Australia");
  ship(/\b(ships?|shipping|delivery|deliver)\b[^.]{0,50}\b(within|to|across|in|throughout)\s+canada\b/i, "CA", "ships within Canada");
  const phones = `${text} ${(p.html ?? "").match(/tel:[^"']+/g)?.join(" ") ?? ""}`;
  if (/(\+1|tel:1?)[\s.(-]*\d{3}[\s.)-]*\d{3}[\s.-]*\d{4}\b|\b1-8(00|33|44|55|66|77|88)-\d{3}-\d{4}\b|\(\d{3}\)\s?\d{3}-\d{4}\b/.test(phones)) add("US", 1, "phone +1");
  if (/\+44[\s(]*\d/.test(phones)) add("UK", 1, "phone +44");
  if (/\+61[\s(]*\d/.test(phones)) add("AU", 1, "phone +61");
  // Giá ghi rõ US$ hay USD nhiều hơn mọi loại tiền khác cộng lại (lô 7: forevervacation có 13 US$, 6 loại khác).
  const n = (re: RegExp) => (text.match(re) ?? []).length;
  const usd = n(/US\$|\bUSD\b/g), other = n(/€\s?\d|\d\s?€|\bEUR\b|£\s?\d|\bGBP\b|\b(C|A|CA|AU)\$|\b(CAD|AUD)\b/g);
  if (usd >= 3 && usd > other) add("US", 2, `prices in US$ (${usd})`);
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked[0] && ranked[0][1] >= 2 && (ranked.length === 1 || ranked[1]![1] < ranked[0][1]))
    return { market: ranked[0][0], reason: why.get(ranked[0][0])!.join(", ") };
  const english = !p.lang || p.lang.toLowerCase().startsWith("en");
  const generic = /\.(com|net|org|us|co|shop|store|io|app|ai|school|online|site|tech|xyz|club|info|biz|pro)$/.test(p.domain) && english;
  // Chỉ có một dấu hiệu nhỏ cho US (số +1) thì vẫn dùng luật giá $. Trước đây số +1 làm mất luật này (lô 7: krakenkratom).
  const onlyWeakUs = ranked.length === 1 && ranked[0]![0] === "US";
  const dollars = /\$\s?\d/.test(text) && !/[£€]\s?\d|\b(a|c|au|ca)\$\s?\d/i.test(text);
  if ((!ranked.length || onlyWeakUs) && generic && dollars)
    return { market: "US", reason: `English .com site with prices in $${onlyWeakUs ? `, ${why.get("US")!.join(", ")}` : ""}` };
  // Site không phải tiếng Anh, giá toàn bằng euro (lô 8: erotouch.eu tiếng Hà Lan, 128 giá €).
  const euros = n(/€\s?\d|\d\s?€/g);
  if (!ranked.length && !english && euros >= 3 && !/[£$]\s?\d/.test(text))
    return { market: p.lang?.toLowerCase().startsWith("de") ? "DE" : "EU", reason: `prices in € (${euros}), lang ${p.lang}` };
  return null;
}

const SOFTWARE_LD = /^(SoftwareApplication|WebApplication|MobileApplication)$/;
const ldTypes = (ld: unknown[]) => ld.flatMap(x => { const t = (x as { "@type"?: unknown })?.["@type"]; return Array.isArray(t) ? t.map(String) : t ? [String(t)] : []; });

/**
 * dtc hay saas từ trang chủ. Không chắc thì null (research() hỏi model, xem guessHomeBrand).
 * Sửa sau lô 7 và 8 (31/12/2026): JSON-LD SoftwareApplication là saas; site WooCommerce không có sản phẩm nào mà có trang
 * pricing là saas; link pricing tìm cả ở #pricing và mọi link trên trang; site "other" đầy giá tiền mà không có pricing là dtc.
 */
export function decideBrandType(p: Pick<Probe, "platform" | "jsonld" | "navHrefs" | "text"> & Partial<Pick<Probe, "html" | "productCount">>): "dtc" | "saas" | null {
  const productLd = p.jsonld.some(isProductLd);
  const softwareLd = ldTypes(p.jsonld).some(t => SOFTWARE_LD.test(t));
  if (softwareLd && !productLd) return "saas";
  const pricingLink = /\/(pricing|plans)\b/.test(p.navHrefs) || /href=["'][^"']*[/#](pricing|plans)\b/i.test(p.html ?? "");
  const saasText = /(per month|\/mo\b|\/month\b|free trial|sign up|start free|billed (monthly|annually))/i.test(p.text);
  const looksSaas = pricingLink && saasText;
  // WooCommerce mà Store API không trả sản phẩm nào, lại có trang pricing: site SaaS dùng Woo để bán gói (hypersku, mobilemonkey).
  const wooEmpty = p.platform === "woocommerce" && !((p.productCount ?? 0) > 0);
  if (wooEmpty && looksSaas && !productLd) return "saas";
  const sellsProducts = p.platform !== "other" || productLd;
  if (sellsProducts && !looksSaas) return "dtc";
  if (looksSaas && !sellsProducts) return "saas";
  // Site không có nền tảng bán hàng nhưng trang chủ đầy giá sản phẩm và không có trang pricing: là cửa hàng (lô 8: erotouch.eu).
  const prices = (p.text.match(/[$€£]\s?\d|\d\s?€/g) ?? []).length;
  if (!sellsProducts && !pricingLink && prices >= 10) return "dtc";
  return null;
}
