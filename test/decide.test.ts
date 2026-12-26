import { describe, expect, it } from "vitest";
import { decideBrandType, decideMarket, decideMarketWithDomain } from "../src/pipeline/decide.js";

describe("decideMarket", () => {
  it("maps currency to market", () => {
    expect(decideMarket("USD", { lang: "en", domain: "a.com" })).toBe("US");
    expect(decideMarket("GBP", { lang: "en", domain: "a.co.uk" })).toBe("UK");
    expect(decideMarket("EUR", { lang: "de-DE", domain: "a.com" })).toBe("DE");
    expect(decideMarket("EUR", { lang: "en", domain: "a.ie" })).toBe("EU");
    expect(decideMarket("VND", { lang: "en", domain: "a.com" })).toBeNull();
  });
  it("lets a country domain win over a currency that follows the caller's IP", () => {
    expect(decideMarketWithDomain("EUR", { lang: "en", domain: "spellsoflove.co.uk" }).market).toBe("UK");
    expect(decideMarketWithDomain(null, { lang: "en", domain: "boozies.com.au" }).market).toBe("AU");
    expect(decideMarketWithDomain(null, { lang: "en", domain: "snorestop.com" }).market).toBeNull();
  });
});

describe("decideBrandType", () => {
  it("calls a store dtc and a pricing-page app saas", () => {
    expect(decideBrandType({ platform: "shopify", jsonld: [], navHrefs: "/collections/all", text: "Shop now" })).toBe("dtc");
    expect(decideBrandType({ platform: "other", jsonld: [], navHrefs: "/pricing /login", text: "Start free trial, billed annually" })).toBe("saas");
    expect(decideBrandType({ platform: "other", jsonld: [], navHrefs: "/about", text: "Welcome" })).toBeNull();
  });
});
