import { CookieJar } from "tough-cookie";
import { describe, expect, it } from "vitest";
import { verifyAll } from "../src/pipeline/verify/index.js";
import { verifyShopify } from "../src/pipeline/verify/shopify.js";
import { verifyWoo } from "../src/pipeline/verify/woocommerce.js";
import type { Fetcher } from "../src/pipeline/probe.js";
import type { Candidate } from "../src/schema.js";
import { fakeShopify } from "./fake-shopify.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";
const code = (c: string, p: Partial<Candidate> = {}) => ({ code: c, min_order: null, product: null, first_order_only: false, ...p });
const ctx = (fetcher: Fetcher, market = "US") => ({ domain: "a.com", base: "https://a.com", market, jar: new CookieJar(), fetcher });

describe("verifyShopify", () => {
  it("tries up to the cap it is given, and only 5 codes without one", async () => {
    const s = fakeShopify({ codes: { C7: { pct: 10 } } });
    const many = Array.from({ length: 9 }, (_, i) => code(`C${i}`));
    const capped = await verifyShopify(ctx(s.fetcher), many, 8);
    expect(capped.checks.length).toBe(8);
    expect(capped.checks.find(c => c.code === "C7")?.result).toBe("cart_ok");
    const s2 = fakeShopify({ codes: {} });
    const plain = await verifyShopify(ctx(s2.fetcher), many);
    expect(plain.checks.length).toBe(5);
  });

  it("tests every code in one cart, removes each code, and always clears the cart", async () => {
    const s = fakeShopify({ codes: { SNORES10: { pct: 10 } } });
    const out = await verifyShopify(ctx(s.fetcher), [code("SNORES10"), code("FAKE20"), code("WELCOME", { first_order_only: true })]);
    expect(out.checks.map(c => [c.code, c.result, c.reason ?? ""])).toEqual([
      ["SNORES10", "cart_ok", ""], ["FAKE20", "cart_failed", ""], ["WELCOME", "unverifiable", "first_order_only"]]);
    expect(out.checks[0]).toMatchObject({ currency: "USD", valueType: "percentage", value: 10 });
    expect(s.calls.filter(c => c === "POST /cart/add.js")).toHaveLength(1);
    expect(s.calls).toContain('POST /cart/update.js {"discount":""}');
    expect(s.calls.at(-1)).toBe("POST /cart/clear.js");
    expect(s.cartQty()).toBe(0);
    expect(s.calls.some(c => /checkout/.test(c))).toBe(false);
  });

  it("does not trust a cart whose currency does not match the market", async () => {
    const s = fakeShopify({ currencyAfterLocalize: "VND", codes: { NICHOLASMCLEOD: { pct: 15 } } });
    const out = await verifyShopify(ctx(s.fetcher), [code("NICHOLASMCLEOD")]);
    expect(out.checks[0]).toMatchObject({ result: "unverifiable", reason: "market_mismatch", currency: "VND" });
    expect(s.calls.some(c => c.startsWith("POST /cart/update.js"))).toBe(false);
  });

  it("ignores a store's automatic discount when judging a code", async () => {
    const s = fakeShopify({ autoDiscount: 1000, codes: {} });
    const out = await verifyShopify(ctx(s.fetcher), [code("COUPERT10")]);
    expect(out.checks[0]!.result).toBe("cart_failed");
  });

  it("reads the discount from line items when the cart level is empty", async () => {
    const s = fakeShopify({ codes: { EMAIL15: { pct: 15, lineLevel: true } } });
    const out = await verifyShopify(ctx(s.fetcher, "UK"), [code("EMAIL15")]);
    expect(out.checks[0]).toMatchObject({ result: "unverifiable", reason: "market_mismatch" });     // fake cart is USD, market UK
    const s2 = fakeShopify({ codes: { EMAIL15: { pct: 15, lineLevel: true } } });
    const out2 = await verifyShopify(ctx(s2.fetcher), [code("EMAIL15")]);
    expect(out2.checks[0]).toMatchObject({ result: "cart_ok", valueType: "percentage", value: 15 });
  });

  it("raises the quantity to reach min_order", async () => {
    const s = fakeShopify({ codes: { GET15: { pct: 15, minQty: 4 } } });
    const out = await verifyShopify(ctx(s.fetcher), [code("GET15", { min_order: 20 })]);
    expect(out.checks[0]!.result).toBe("cart_ok");
  });

  it("stops at 429 without retrying, marks the rest unverifiable and reports a cart left behind", async () => {
    const s = fakeShopify({ codes: { A: { pct: 10 } }, rateLimitAfter: 5 });
    const out = await verifyShopify(ctx(s.fetcher), [code("A"), code("B"), code("C")]);
    expect(out.blocked).toBe("HTTP 429");
    expect(out.checks.filter(c => c.reason === "blocked").length).toBeGreaterThan(0);
    expect(out.cartLeft).toBe(true);
  });

  it("moves to the www host first when the store redirects there, so the cart cookie stays on one host", async () => {
    const s = fakeShopify({ codes: { DEC15: { pct: 15 } } });
    const hosts: string[] = [];
    const f: Fetcher = async (url, opts) => {
      const u = new URL(url);
      hosts.push(u.host);
      if (u.host === "a.com") return new Response(null, { status: 301, headers: { location: `https://www.a.com${u.pathname}${u.search}` } });
      return s.fetcher(url, opts);
    };
    const out = await verifyShopify(ctx(f), [code("DEC15")]);
    expect(out.checks[0]!.result).toBe("cart_ok");
    expect(out.note).toBe("cart host www.a.com");
    expect(hosts[0]).toBe("a.com");
    expect(hosts.slice(1).every(h => h === "www.a.com")).toBe(true);
  });
});

describe("verifyWoo", () => {
  const woo = (applyReply: (code: string) => Response) => {
    const calls: string[] = [];
    const f: Fetcher = async (url, opts) => {
      const p = new URL(url).pathname.replace("/wp-json/wc/store/v1", "");
      calls.push(`${opts?.method ?? "GET"} ${p} nonce=${opts?.headers?.Nonce ?? ""}`);
      if (p === "/cart") return new Response(JSON.stringify({ items: [{ key: "k1" }], totals: { total_discount: "0" } }), { headers: { nonce: "N1", "cart-token": "T1" } });
      if (p === "/products") return Response.json([{ id: 7, type: "simple", is_purchasable: true, prices: { price: "1500", currency_minor_unit: 2 } }]);
      if (p === "/cart/add-item") return Response.json({});
      if (p === "/cart/apply-coupon") return applyReply(JSON.parse(String(opts?.body)).code);
      return Response.json({});
    };
    return { f, calls };
  };
  it("reads coupon errors and disabled coupons", async () => {
    const a = woo(c => c === "OK10" ? Response.json({ totals: { total_discount: "150", currency_code: "USD" } })
      : Response.json({ code: "woocommerce_rest_cart_coupon_error", message: "Coupon &quot;fake&quot; does not exist!" }, { status: 400 }));
    const out = await verifyWoo(ctx(a.f), [code("OK10"), code("FAKE")]);
    expect(out.checks.map(c => [c.code, c.result])).toEqual([["OK10", "cart_ok"], ["FAKE", "cart_failed"]]);
    expect(out.checks[1]!.message).toBe('Coupon "fake" does not exist!');
    expect(a.calls.some(c => c.includes("apply-coupon nonce=N1"))).toBe(true);
    expect(a.calls.some(c => c.includes("remove-item"))).toBe(true);
    const b = woo(() => Response.json({ code: "woocommerce_rest_cart_coupon_disabled", message: "Coupons are disabled." }, { status: 404 }));
    const out2 = await verifyWoo(ctx(b.f), [code("X")]);
    expect(out2.brandStatus).toBe("coupons_disabled");
  });
});

describe("verifyAll", () => {
  const cand = (p: Partial<Candidate>): Candidate => ({ kind: "code", code: "X", discount_type: "percent", value: 10, min_order: null, product: null,
    first_order_only: false, ends: null, target_url: null, source: "brand_site", status: "brand_display",
    evidence: { url: "https://a.com/", quote: "x", fetched_at: "" }, ...p });
  it("sends Magento and other platforms to the browser queue and never tests Long's codes", async () => {
    const r = await verifyAll("a.com", "magento", "US", [cand({ code: "M1" }), cand({ code: "LONG", source: "exclusive" })], async () => { throw new Error("no request expected"); });
    expect(r.outcome.checks).toEqual([{ code: "M1", result: "unverifiable", method: "none", reason: "needs_browser" }]);
    expect(r.cands.find(c => c.code === "LONG")!.status).toBe("brand_display");
  });
});
