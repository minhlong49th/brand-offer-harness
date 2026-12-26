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
export function decideMarketWithDomain(currency: string | null, p: Pick<Probe, "lang" | "domain">): { market: MarketCode | null; reason: string } {
  const tld = p.domain.split(".").slice(-2).join(".");
  const byTld: Record<string, MarketCode> = { "co.uk": "UK", "uk": "UK", "com.au": "AU", "au": "AU", "ca": "CA", "de": "DE" };
  const last = p.domain.split(".").pop() ?? "";
  const fromTld = byTld[tld] ?? byTld[last];
  const fromCur = decideMarket(currency, p);
  if (fromTld && fromCur && fromTld !== fromCur) return { market: fromTld, reason: `domain ${p.domain} over currency ${currency}` };
  if (fromCur) return { market: fromCur, reason: `currency ${currency}` };
  if (fromTld) return { market: fromTld, reason: `domain ${p.domain}` };
  return { market: null, reason: `unknown currency ${currency ?? "none"}` };
}

export function decideBrandType(p: Pick<Probe, "platform" | "jsonld" | "navHrefs" | "text">): "dtc" | "saas" | null {
  const sellsProducts = p.platform !== "other" || p.jsonld.some(isProductLd);
  const looksSaas = /\/(pricing|plans)\b/.test(p.navHrefs)
    && /(per month|\/mo\b|free trial|sign up|start free|billed (monthly|annually))/i.test(p.text);
  if (sellsProducts && !looksSaas) return "dtc";
  if (looksSaas && !sellsProducts) return "saas";
  return null;
}
