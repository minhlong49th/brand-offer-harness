import type { CookieJar } from "tough-cookie";
import type { Candidate } from "../../schema.js";
import type { Fetcher } from "../probe.js";

export type VerifyResult = "cart_ok" | "cart_failed" | "unverifiable" | "coupons_disabled";

export interface CodeCheck {
  code: string;
  result: VerifyResult;
  method: "shopify_cart" | "woo_store_api" | "browser" | "none";
  reason?: string;            // market_mismatch, first_order_only, checkout_only, blocked, no_product, ...
  currency?: string | null;
  totalBefore?: number | null;
  totalAfter?: number | null;
  valueType?: "percentage" | "fixed_amount" | null;
  value?: number | null;
  message?: string;
}

export interface VerifyOutcome {
  checks: CodeCheck[];
  blocked?: string;           // 403, 429, bot_check: dừng brand tới lần chạy sau
  cartLeft?: boolean;         // xóa giỏ thất bại
  note?: string;              // ghi chú cho review, vd. host giỏ đã đổi sang www
  brandStatus?: "coupons_disabled";
  agentJobs?: string[];       // code xếp hàng cho agent trình duyệt trên máy Long (bảng browser_jobs)
}

export interface VerifyCtx {
  domain: string;
  base: string;               // https://domain
  market: string | null;
  jar: CookieJar;
  fetcher: Fetcher;
  sleep?: (ms: number) => Promise<void>;
}

export const MARKET_COUNTRY: Record<string, string> = { US: "US", UK: "GB", CA: "CA", AU: "AU", DE: "DE", EU: "IE" };
export const MARKET_CURRENCY: Record<string, string> = { US: "USD", UK: "GBP", CA: "CAD", AU: "AUD", DE: "EUR", EU: "EUR" };

export class BlockedError extends Error {}

const CHALLENGE = /(just a moment|cf-chl|px-captcha|attention required|verify you are human|captcha-delivery)/i;

/** Đọc JSON; 403, 429 hoặc trang kiểm tra bot thì ném BlockedError để dừng brand, không thử vượt. */
export async function json(res: Response): Promise<any> {
  if (res.status === 403 || res.status === 429) throw new BlockedError(`HTTP ${res.status}`);
  const body = await res.text();
  if (CHALLENGE.test(body.slice(0, 5000))) throw new BlockedError("bot_check");
  try { return JSON.parse(body); } catch { throw new Error(`not JSON (HTTP ${res.status})`); }
}

export type CodeToCheck = Pick<Candidate, "code" | "min_order" | "product" | "first_order_only">;
