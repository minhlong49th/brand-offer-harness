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
  const g = guessMarket(p);
  if (g) return { market: g.market, reason: `guessed: ${g.reason}` };
  return { market: null, reason: `unknown currency ${currency ?? "none"}` };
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
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked[0] && ranked[0][1] >= 2 && (ranked.length === 1 || ranked[1]![1] < ranked[0][1]))
    return { market: ranked[0][0], reason: why.get(ranked[0][0])!.join(", ") };
  const generic = /\.(com|net|org|us|co|shop|store)$/.test(p.domain) && (!p.lang || p.lang.toLowerCase().startsWith("en"));
  if (!ranked.length && generic && /\$\s?\d/.test(text) && !/[£€]\s?\d|\b(a|c|au|ca)\$\s?\d/i.test(text))
    return { market: "US", reason: "English .com site with prices in $" };
  return null;
}

export function decideBrandType(p: Pick<Probe, "platform" | "jsonld" | "navHrefs" | "text">): "dtc" | "saas" | null {
  const sellsProducts = p.platform !== "other" || p.jsonld.some(isProductLd);
  const looksSaas = /\/(pricing|plans)\b/.test(p.navHrefs)
    && /(per month|\/mo\b|free trial|sign up|start free|billed (monthly|annually))/i.test(p.text);
  if (sellsProducts && !looksSaas) return "dtc";
  if (looksSaas && !sellsProducts) return "saas";
  return null;
}
