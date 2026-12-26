import { describe, expect, it } from "vitest";
import { assertSafeClick, assertSafeField, detectBlockIn, isCheckoutUrl } from "../src/browser/driver.js";
import { lazyDriver } from "../src/browser/index.js";
import { readTotal, verifyBrowser } from "../src/pipeline/verify/browser.js";
import { verifyAll } from "../src/pipeline/verify/index.js";
import type { Candidate } from "../src/schema.js";
import { fakeDriver } from "./fake-browser.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";
const code = (c: string, p: Partial<Candidate> = {}) => ({ code: c, min_order: null, product: null, first_order_only: false, ...p });

describe("browser safety rules", () => {
  it("refuses personal and payment fields, payment buttons and checkout pages", () => {
    expect(() => assertSafeField({ type: "email", name: "billing_email" })).toThrow();
    expect(() => assertSafeField({ name: "billing_phone" })).toThrow();
    expect(() => assertSafeField({ autocomplete: "cc-number" })).toThrow();
    expect(() => assertSafeField({ type: "password" })).toThrow();
    expect(() => assertSafeField({ name: "coupon_code", placeholder: "Coupon code" })).not.toThrow();
    expect(() => assertSafeClick("Proceed to checkout")).toThrow();
    expect(() => assertSafeClick("Place order")).toThrow();
    expect(() => assertSafeClick("Apply coupon")).not.toThrow();
    expect(isCheckoutUrl("https://a.com/checkouts/123")).toBe(true);
    expect(isCheckoutUrl("https://a.com/checkout/")).toBe(true);
    expect(isCheckoutUrl("https://a.com/checkout/cart/")).toBe(false);
  });
  it("recognises captcha, bot walls and login walls", () => {
    expect(detectBlockIn("https://a.com/", '<div class="cf-turnstile"></div>')).toBe("captcha");
    expect(detectBlockIn("https://a.com/", "<title>Just a moment...</title>")).toBe("bot_wall");
    expect(detectBlockIn("https://a.com/account/login", '<input type="password">')).toBe("login_wall");
    expect(detectBlockIn("https://a.com/cart", "<p>Cart</p>")).toBeNull();
  });
  it("reads the cart total", () => {
    expect(readTotal("Subtotal\n$40.00\nTotal\n$34.00")).toBe(34);
    expect(readTotal("Subtotal £1,240.50")).toBe(1240.5);
    expect(readTotal("Your cart is empty")).toBeNull();
  });
});

describe("verifyBrowser", () => {
  it("adds one product, tries each code, removes it, empties the cart and never opens checkout", async () => {
    const f = fakeDriver({ codes: { SAVE10: 4 }, removeCode: true });
    const out = await verifyBrowser(f.driver, "shop.com", "woocommerce", [code("SAVE10"), code("FAKE20")]);
    expect(out.checks.map(c => [c.code, c.result])).toEqual([["SAVE10", "cart_ok"], ["FAKE20", "cart_failed"]]);
    expect(out.checks[0]).toMatchObject({ totalBefore: 40, totalAfter: 36 });
    expect(f.log).toContain("click a.woocommerce-remove-coupon");
    expect(f.log.some(l => /checkout\/?$/.test(l))).toBe(false);
    expect(f.cartQty()).toBe(0);
    expect(f.log.at(-1)).toBe("close");
  });
  it("opens a hidden coupon field", async () => {
    const f = fakeDriver({ codes: { SAVE10: 4 }, revealLink: true, removeCode: true });
    const out = await verifyBrowser(f.driver, "shop.com", "other", [code("SAVE10")]);
    expect(out.checks[0]!.result).toBe("cart_ok");
  });
  it("stops at a captcha without touching it", async () => {
    const f = fakeDriver({ codes: {}, home: '<div class="g-recaptcha"></div>' });
    const out = await verifyBrowser(f.driver, "shop.com", "bigcommerce", [code("A")]);
    expect(out.checks[0]).toMatchObject({ result: "unverifiable", reason: "captcha" });
    expect(f.log.filter(l => l.startsWith("click"))).toEqual([]);
  });
  it("marks a code unverifiable when the field is only on the checkout page", async () => {
    const f = fakeDriver({ codes: { A: 4 }, couponOnCheckout: true });
    const out = await verifyBrowser(f.driver, "shop.com", "other", [code("A")]);
    expect(out.checks[0]).toMatchObject({ result: "unverifiable", reason: "checkout_only" });
    expect(f.cartQty()).toBe(0);
  });
  it("refuses to type a code into a field that looks like email", async () => {
    const f = fakeDriver({ codes: { A: 4 }, couponField: { type: "email", name: "email" } });
    const out = await verifyBrowser(f.driver, "shop.com", "other", [code("A")]);
    expect(out.checks[0]).toMatchObject({ result: "unverifiable", reason: "unsafe_step" });
    expect(f.log.some(l => l.startsWith("fill"))).toBe(false);
  });
});

describe("verifyAll with a browser", () => {
  const cand = (p: Partial<Candidate>): Candidate => ({ kind: "code", code: "X", discount_type: "percent", value: 10, min_order: null, product: null,
    first_order_only: false, ends: null, target_url: null, source: "brand_site", status: "brand_display",
    evidence: { url: "https://a.com/", quote: "x", fetched_at: "" }, ...p });
  it("sends BigCommerce codes to the browser and queues what the browser cannot test", async () => {
    const f = fakeDriver({ codes: { OK5: 2 }, removeCode: true });
    const r = await verifyAll("shop.com", "bigcommerce", "US", [cand({ code: "OK5" })], async () => { throw new Error("no HTTP expected"); }, { driver: f.driver });
    expect(r.cands[0]!.status).toBe("cart_ok");
    const g = fakeDriver({ codes: {}, couponOnCheckout: true });
    const r2 = await verifyAll("shop.com", "other", "US", [cand({ code: "B" })], async () => { throw new Error("no HTTP expected"); }, { driver: g.driver });
    expect(r2.outcome.agentJobs).toEqual(["B"]);
  });
  it("opens the browser only when a page is needed and limits open pages", async () => {
    let made = 0, open = 0, peak = 0;
    const d = lazyDriver(() => { made++; return { name: "x", async newPage() { open++; peak = Math.max(peak, open);
      return { close: async () => { open--; } } as never; }, async shutdown() {} }; }, 2);
    expect(made).toBe(0);
    const pages = await Promise.all([d.newPage({ domain: "a" }), d.newPage({ domain: "b" })]);
    const third = d.newPage({ domain: "c" });
    await new Promise(r => setTimeout(r, 20));
    expect(open).toBe(2);
    await pages[0]!.close();
    await (await third).close();
    expect(made).toBe(1); expect(peak).toBe(2);
  });
});
