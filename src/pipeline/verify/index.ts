import { CookieJar } from "tough-cookie";
import { cfg } from "../../config.js";
import type { BrowserDriver } from "../../browser/driver.js";
import type { Candidate } from "../../schema.js";
import { RANK } from "../dedupe.js";
import type { Fetcher, Platform } from "../probe.js";
import { NEEDS_AGENT, verifyBrowser } from "./browser.js";
import { verifyShopify } from "./shopify.js";
import type { CodeCheck, VerifyOutcome } from "./types.js";
import { verifyWoo } from "./woocommerce.js";

/**
 * Thử giỏ cho các code của một brand. Thứ tự theo spec: Shopify và WooCommerce bằng HTTP; lỗi kỹ thuật (không phải 429, 403
 * hay trang chặn bot) thì thử lại bằng trình duyệt nếu playwright_fallback bật. Magento, BigCommerce và site khác đi thẳng trình
 * duyệt. Code trình duyệt cũng không thử được (CAPTCHA, ô code chỉ ở checkout, ...) thì xếp hàng cho agent trên máy Long.
 * Gặp 429 thì dừng brand tới lần chạy sau. Code Long nhập và deal không thử.
 */
/** Số mã thử giỏ tối đa cho brand này: 5, hoặc max_codes_per_brand_simplycodes khi ít nhất nửa số mã từ SimplyCodes. */
export function codeCap(codes: Pick<Candidate, "source">[]): number {
  const v = cfg().verify;
  const sc = codes.filter(c => c.source === "simplycodes").length;
  return codes.length && sc * 2 >= codes.length ? Math.max(v.max_codes_per_brand, v.max_codes_per_brand_simplycodes) : v.max_codes_per_brand;
}

export async function verifyAll(domain: string, platform: Platform, market: string | null, cands: Candidate[], fetcher: Fetcher,
  opts: { driver?: BrowserDriver } = {}): Promise<{ cands: Candidate[]; outcome: VerifyOutcome }> {
  // Mỗi code thử một lần, nguồn mạnh trước (trang brand trước trang coupon), vì mỗi brand chỉ thử tối đa max_codes_per_brand code.
  const seen = new Set<string>();
  const codes = cands.filter(c => c.kind === "code" && c.source !== "exclusive" && c.code)
    .sort((a, b) => RANK.indexOf(a.source) - RANK.indexOf(b.source))
    .filter(c => { const k = c.code!.toUpperCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  if (!codes.length) return { cands, outcome: { checks: [] } };
  const cap = codeCap(codes);
  const ctx = { domain, base: `https://${domain}`, market, jar: new CookieJar(), fetcher };
  let outcome: VerifyOutcome;
  if (platform === "shopify") outcome = await verifyShopify(ctx, codes, cap);
  else if (platform === "woocommerce") outcome = await verifyWoo(ctx, codes, cap);
  else outcome = { checks: codes.map(c => ({ code: c.code!, result: "unverifiable", method: "none", reason: "needs_browser" })) };

  const retry = outcome.blocked ? [] : outcome.checks.filter(k => k.reason === "needs_browser" || (k.reason === "error" && cfg().verify.playwright_fallback));
  if (retry.length && opts.driver) {
    const byCode = new Set(retry.map(k => k.code.toUpperCase()));
    const b = await verifyBrowser(opts.driver, domain, platform, codes.filter(c => byCode.has(c.code!.toUpperCase())), cap);
    const got = new Map(b.checks.map(k => [k.code.toUpperCase(), k] as const));
    outcome = { ...outcome, checks: outcome.checks.map(k => got.get(k.code.toUpperCase()) ?? k),
      blocked: outcome.blocked ?? b.blocked, cartLeft: outcome.cartLeft || b.cartLeft };
  }
  if (!outcome.blocked) {
    const jobs = outcome.checks.filter(k => k.result === "unverifiable" && k.reason && NEEDS_AGENT.has(k.reason)).map(k => k.code);
    if (jobs.length) outcome.agentJobs = jobs;
  }

  const byCode = new Map(outcome.checks.map(x => [x.code.toUpperCase(), x] as const));
  const updated = cands.map(c => {
    if (outcome.brandStatus === "coupons_disabled" && c.kind === "code" && c.source !== "exclusive") return { ...c, status: "coupons_disabled" as const };
    const k: CodeCheck | undefined = c.code ? byCode.get(c.code.toUpperCase()) : undefined;
    return k && c.source !== "exclusive" ? { ...c, status: k.result } : c;
  });
  return { cands: updated, outcome };
}
