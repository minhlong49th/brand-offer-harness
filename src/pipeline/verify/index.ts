import { CookieJar } from "tough-cookie";
import type { Candidate } from "../../schema.js";
import type { Fetcher, Platform } from "../probe.js";
import { verifyShopify } from "./shopify.js";
import type { CodeCheck, VerifyOutcome } from "./types.js";
import { verifyWoo } from "./woocommerce.js";

/**
 * Thử giỏ cho các code của một brand theo nền tảng. Magento, BigCommerce và site khác chưa có cách thử bằng HTTP:
 * ghi unverifiable với lý do needs_browser để vào hàng agent trình duyệt hoặc review.
 * Code Long nhập không thử. Deal không thử.
 */
export async function verifyAll(domain: string, platform: Platform, market: string | null, cands: Candidate[], fetcher: Fetcher)
  : Promise<{ cands: Candidate[]; outcome: VerifyOutcome }> {
  const codes = cands.filter(c => c.kind === "code" && c.source !== "exclusive" && c.code);
  if (!codes.length) return { cands, outcome: { checks: [] } };
  const ctx = { domain, base: `https://${domain}`, market, jar: new CookieJar(), fetcher };
  let outcome: VerifyOutcome;
  if (platform === "shopify") outcome = await verifyShopify(ctx, codes);
  else if (platform === "woocommerce") outcome = await verifyWoo(ctx, codes);
  else outcome = { checks: codes.map(c => ({ code: c.code!, result: "unverifiable", method: "none", reason: "needs_browser" })) };
  const byCode = new Map(outcome.checks.map(x => [x.code.toUpperCase(), x] as const));
  const updated = cands.map(c => {
    if (outcome.brandStatus === "coupons_disabled" && c.kind === "code" && c.source !== "exclusive") return { ...c, status: "coupons_disabled" as const };
    const k: CodeCheck | undefined = c.code ? byCode.get(c.code.toUpperCase()) : undefined;
    return k && c.source !== "exclusive" ? { ...c, status: k.result } : c;
  });
  return { cands: updated, outcome };
}
