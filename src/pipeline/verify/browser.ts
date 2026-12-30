import * as cheerio from "cheerio";
import { cfg } from "../../config.js";
import { isCheckoutUrl, UnsafeActionError, type BrowserDriver, type BrowserPage } from "../../browser/driver.js";
import type { Platform } from "../probe.js";
import type { CodeCheck, CodeToCheck, VerifyOutcome } from "./types.js";

const ADD = ["button[name='add']", "button.single_add_to_cart_button", "#add-to-cart", "#form-action-addToCart", "#product-addtocart-button",
  "[data-testid*='add-to-cart' i]", "button[class*='add-to-cart' i]", "button:has-text('Add to cart')", "button:has-text('Add to bag')",
  "button:has-text('Add to basket')", "input[type='submit'][value*='Add to cart' i]"];
const COUPON_INPUT = ["input[name*='coupon' i]", "input[id*='coupon' i]", "input[name*='discount' i]", "input[id*='discount' i]",
  "input[placeholder*='coupon' i]", "input[placeholder*='discount' i]", "input[placeholder*='promo' i]", "input[name*='promo' i]",
  "input[placeholder*='voucher' i]", "input[name*='voucher' i]", "input[placeholder*='gift' i]"];
const REVEAL = ["a:has-text('coupon')", "button:has-text('coupon')", "summary:has-text('discount')", "summary:has-text('coupon')",
  "button:has-text('promo')", "a:has-text('promo')", "button:has-text('discount code')", "a:has-text('discount code')"];
const APPLY = ["button[name='apply_coupon']", "#coupon-apply", "button[value*='Apply' i]", "button:has-text('Apply')", "input[type='submit'][value*='Apply' i]"];
const REMOVE_CODE = ["a.woocommerce-remove-coupon", "[aria-label*='remove coupon' i]", "[aria-label*='remove discount' i]", "button:has-text('Remove coupon')",
  "a:has-text('Remove coupon')", "button.cart-coupon-remove"];
const REMOVE_ITEM = ["a.remove", "[aria-label*='remove' i][href*='remove']", "button[aria-label*='remove' i]", "a.cart-remove", "button.action-delete", "a:has-text('Remove')"];

const CART_PATH: Partial<Record<Platform, string>> = { bigcommerce: "/cart.php", magento: "/checkout/cart/", woocommerce: "/cart/" };
const REJECT = /(invalid|not valid|isn'?t valid|not applicable|cannot be applied|can'?t be applied|unable to apply|has expired|is expired|does not exist|doesn'?t exist|not found|no longer|not recognized|incorrect|không hợp lệ|hết hạn)/i;
const FIRST_ORDER = /(first order|first purchase|new customers? only)/i;

const money = (s: string) => Number(s.replace(/[^\d.,]/g, "").replace(/,(?=\d{3}\b)/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));

/** Tổng tiền đọc từ chữ trên trang giỏ: dòng "Total" cuối cùng, không có thì "Subtotal". */
export function readTotal(text: string): number | null {
  const lines = text.split(/\n+/).map(x => x.trim()).filter(Boolean);
  const pick = (re: RegExp) => {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!re.test(lines[i]!)) continue;
      const m = (lines[i]! + " " + (lines[i + 1] ?? "")).match(/[$£€]\s?\d[\d.,]*|\d[\d.,]*\s?(?:USD|GBP|EUR|CAD|AUD|kr)\b|\d+[.,]\d{2}/);
      if (m) { const v = money(m[0]); if (Number.isFinite(v)) return v; }
    }
    return null;
  };
  return pick(/^(order total|grand total|estimated total|total)\b/i) ?? pick(/^subtotal\b/i);
}

function productLink(base: string, html: string): string | null {
  const $ = cheerio.load(html);
  const host = new URL(base).host;
  for (const a of $("a[href]").toArray()) {
    const href = $(a).attr("href")!;
    let u: URL;
    try { u = new URL(href, base); } catch { continue; }
    if (u.host !== host || isCheckoutUrl(u.href)) continue;
    if (/\/(products?|p|shop|item)\/[^/]+/i.test(u.pathname) && !/\.(json|xml|js)$/i.test(u.pathname)) { u.search = ""; u.hash = ""; return u.href; }
  }
  return null;
}

/**
 * Thử code bằng trình duyệt theo kịch bản của spec: thêm một sản phẩm, mở trang giỏ, tìm ô code, áp từng code và đọc tổng tiền.
 * Dừng và ghi unverifiable khi gặp CAPTCHA, trang chặn bot, trang đăng nhập, khi ô code chỉ có ở checkout, hoặc quá brand_timeout_ms.
 * Chỉ gõ code vào ô code; không mở checkout và không bấm nút thanh toán (driver từ chối).
 */
export async function verifyBrowser(driver: BrowserDriver, domain: string, platform: Platform, codes: CodeToCheck[], cap?: number): Promise<VerifyOutcome> {
  const c = cfg();
  const base = `https://${domain}`;
  const todo = codes.filter(x => x.code).slice(0, cap ?? c.verify.max_codes_per_brand);
  const checks: CodeCheck[] = [];
  const deadline = Date.now() + c.browser.brand_timeout_ms;
  const left = () => { if (Date.now() > deadline) throw new StopError("timeout"); };
  const rest = (reason: string, message?: string) => {
    const done = new Set(checks.map(x => x.code));
    for (const x of todo) if (!done.has(x.code!)) checks.push({ code: x.code!, result: "unverifiable", method: "browser", reason, ...(message ? { message } : {}) });
  };
  let page: BrowserPage | undefined;
  let added = false;
  let outcome: VerifyOutcome = { checks };
  try {
    page = await driver.newPage({ domain });
    const visit = async (u: string) => {
      left();
      const r = await page!.goto(u);
      if (r.status === 429) throw new StopError("blocked", "HTTP 429");
      if (r.status === 403) throw new StopError("bot_wall", "HTTP 403");
      const b = await page!.detectBlock();
      if (b) throw new StopError(b);
    };
    await visit(base);
    const prod = productLink(base, await page.html());
    if (!prod) throw new StopError("no_product");
    await visit(prod);
    const add = await page.find(ADD);
    if (!add) throw new StopError("no_add_button");
    await page.click(add);
    added = true;
    await page.waitFor("[class*='cart-count' i], [data-cart-count]", 3000);
    await visit(base + (CART_PATH[platform] ?? "/cart"));
    const before = readTotal(await page.text());
    if (before === null || before <= 0) throw new StopError("cart_empty");
    let input = await page.find(COUPON_INPUT);
    if (!input) {
      const reveal = await page.find(REVEAL);
      if (reveal) { await page.click(reveal); input = await page.find(COUPON_INPUT); }
    }
    if (!input) throw new StopError("checkout_only");
    let baseline = before;
    for (const x of todo) {
      left();
      const code = x.code!;
      input = (await page.find(COUPON_INPUT)) ?? input;
      await page.fill(input, code);
      const apply = await page.find(APPLY);
      if (apply) await page.click(apply); else await page.press(input, "Enter");
      await page.waitFor("[class*='notice' i], [class*='message' i], [role='alert'], [class*='error' i]", 5000);
      const text = await page.text();
      if (await page.detectBlock()) throw new StopError("captcha");
      const after = readTotal(text);
      if (after !== null && after < baseline - 0.001) {
        checks.push({ code, result: "cart_ok", method: "browser", totalBefore: baseline, totalAfter: after });
        const rm = await page.find(REMOVE_CODE);
        if (!rm) { baseline = after; if (todo.length > checks.length) throw new StopError("could_not_remove_code"); continue; }
        await page.click(rm);
        await page.waitFor("[role='alert'], [class*='notice' i]", 3000);
        baseline = readTotal(await page.text()) ?? baseline;
      } else if (REJECT.test(text)) {
        checks.push(x.first_order_only || FIRST_ORDER.test(text)
          ? { code, result: "unverifiable", method: "browser", reason: "first_order_only" }
          : { code, result: "cart_failed", method: "browser", totalBefore: baseline, totalAfter: after });
      } else {
        checks.push({ code, result: "unverifiable", method: "browser", reason: "no_change" });
      }
    }
  } catch (e) {
    if (e instanceof StopError) {
      rest(e.reason, e.message || undefined);
      if (e.reason === "blocked") outcome = { checks, blocked: e.message };
    } else if (e instanceof UnsafeActionError) rest("unsafe_step", e.message);
    else rest("error", String(e));
  }
  if (page) {
    if (added) {
      try {
        for (let i = 0; i < 5; i++) { const rm = await page.find(REMOVE_ITEM); if (!rm) break; await page.click(rm); }
        if (await page.find(REMOVE_ITEM)) outcome.cartLeft = true;
      } catch { outcome.cartLeft = true; }
    }
    await page.close();
  }
  return outcome;
}

class StopError extends Error {
  constructor(public reason: string, message = "") { super(message); }
}

/** Lý do mà agent trình duyệt trên máy Long có thể làm tiếp; 429 thì chờ lần chạy sau, không xếp hàng. */
export const NEEDS_AGENT = new Set(["captcha", "bot_wall", "login_wall", "checkout_only", "no_add_button", "no_product", "cart_empty", "no_change", "error", "timeout", "needs_browser"]);
