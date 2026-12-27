import { describe, expect, it } from "vitest";
import { dealProblem, filterDeals, saysSitewide } from "../src/pipeline/deal-filter.js";
import { makeTitle } from "../src/pipeline/title.js";
import type { Candidate } from "../src/schema.js";

const deal = (quote: string, p: Partial<Candidate> = {}): Candidate => ({ kind: "deal", code: null, discount_type: "other", value: null, min_order: null,
  product: null, first_order_only: false, ends: null, target_url: "https://a.com/", source: "brand_site", status: "brand_display",
  evidence: { url: "https://a.com/", quote, fetched_at: "" }, ...p });

describe("dealProblem", () => {
  const today = "2026-12-27";
  it("drops a sale banner with no amount, and things that are not discounts", () => {
    expect(dealProblem(deal("New Year Deals"), [], today)).toBe("no_offer_in_quote");
    expect(dealProblem(deal("End of Year Sale - shop now"), [], today)).toBe("no_offer_in_quote");
    expect(dealProblem(deal("Shipping Protection on orders $100+", { discount_type: "free_shipping" }), [], today)).toBe("not_a_discount");
    expect(dealProblem(deal("Order Sample, Get 100% Refund"), [], today)).toBe("not_a_discount");
  });
  it("drops Black Friday deals after the event and deals that only repeat a code", () => {
    expect(dealProblem(deal("Buy 1 Get 1 Free - Black Friday"), [], today)).toBe("event_over");
    expect(dealProblem(deal("Buy 1 Get 1 Free - Black Friday"), [], "2026-11-28")).toBeNull();
    expect(dealProblem(deal("15% off with code CANMAKEGIFT", { discount_type: "percent", value: 15 }), ["CANMAKEGIFT"], today)).toBe("duplicate_of_code");
  });
  it("keeps real deals", () => {
    expect(dealProblem(deal("Free Shipping & Free Returns on all orders", { discount_type: "free_shipping" }), [], today)).toBeNull();
    expect(dealProblem(deal("Free shipping on orders over $50", { discount_type: "free_shipping", min_order: 50 }), [], today)).toBeNull();
    expect(dealProblem(deal("Buy 2, get 1 free on all plant food"), [], today)).toBeNull();
    expect(dealProblem(deal("Save up to 25% on paddles", { discount_type: "up_to_percent", value: 25 }), [], today)).toBeNull();
  });
  it("never filters codes", () => {
    const code = deal("New Year Deals", { kind: "code", code: "NY10" });
    expect(filterDeals([code, deal("New Year Deals")], today).kept).toEqual([code]);
  });
});

describe("title scope", () => {
  it("writes Sitewide only when the quote says so", () => {
    expect(saysSitewide("15% off sitewide this weekend")).toBe(true);
    const base = { kind: "deal" as const, discount_type: "percent" as const, value: 15, min_order: null, product: null, first_order_only: false };
    expect(makeTitle({ ...base, evidence: { quote: "15% off sitewide" } }, "US")).toBe("15% Off Sitewide");
    expect(makeTitle({ ...base, evidence: { quote: "15% off when you subscribe" } }, "US")).toBe("15% Off");
    expect(makeTitle({ ...base, discount_type: "free_shipping", value: null, evidence: { quote: "Free shipping to Florida" } }, "US")).toBe("Free Shipping");
  });
});
