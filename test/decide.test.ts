import { describe, expect, it } from "vitest";
import { decideBrandType, decideMarket, decideMarketWithDomain, guessMarket } from "../src/pipeline/decide.js";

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

describe("guessMarket", () => {
  it("uses the address in structured data and the lang region", () => {
    expect(guessMarket({ lang: "en", domain: "a1supplements.com", jsonld: [{ "@type": "Organization", address: { addressCountry: "US" } }] })?.market).toBe("US");
    expect(guessMarket({ lang: "en-GB", domain: "strauss.com" })?.market).toBe("UK");
    expect(guessMarket({ lang: "de-DE", domain: "strauss.com" })?.market).toBe("DE");
  });
  it("adds up shipping lines and phone numbers", () => {
    expect(guessMarket({ lang: "en", domain: "campusbear.com", text: "Free shipping on all orders within the US over $10. Call (800) 555-1234" })?.market).toBe("US");
    expect(guessMarket({ lang: "en", domain: "shop.com", text: "Phone +1 555 123 4567" })).toBeNull();
  });
  it("falls back to US for an English .com site priced in $ only", () => {
    expect(guessMarket({ lang: "en", domain: "flashrouters.com", text: "Router $199.99" })?.reason).toMatch(/\$/);
    expect(guessMarket({ lang: "en", domain: "shop.com", text: "Router £199.99 or $250" })).toBeNull();
    expect(guessMarket({ lang: "fr", domain: "shop.com", text: "Router $199" })).toBeNull();
  });
  it("does nothing on a tie", () => {
    expect(guessMarket({ lang: "en", domain: "shop.com", text: "Ships within the US. Ships within Canada." })).toBeNull();
  });
});
