import { describe, expect, it } from "vitest";
import { resolveLink, registrable } from "../src/pipeline/resolve-link.js";

describe("resolveLink", () => {
  it("reads UpPromote links without opening them and drops the query", () => {
    expect(resolveLink("https://snorestop.com/collections/all?sca_ref=11610261.TWHUW22BJX&utm_source=uppromote"))
      .toEqual({ domain: "snorestop.com", landing: "https://snorestop.com/" });
    expect(resolveLink("https://www.spellsoflove.co.uk?sca_ref=11733145.vbV4qBtV4l"))
      .toEqual({ domain: "spellsoflove.co.uk", landing: "https://www.spellsoflove.co.uk/" });
  });
  it("keeps the registrable domain of a subdomain shop", () => {
    expect(registrable("shop.tolevita.com")).toBe("tolevita.com");
    expect(registrable("shopping.australianflagmakers.com.au")).toBe("australianflagmakers.com.au");
  });
  it("reads Awin and ShareASale destinations", () => {
    expect(resolveLink("https://www.awin1.com/cread.php?awinmid=1&awinaffid=2&ued=https%3A%2F%2Fwww.brand.co.uk%2Fsale"))
      .toMatchObject({ domain: "brand.co.uk" });
    expect(resolveLink("https://shareasale.com/r.cfm?b=1&u=2&m=3&urllink=www.shop.com%2Fx")).toMatchObject({ domain: "shop.com" });
  });
  it("sends Impact short links to review", () => {
    expect(resolveLink("https://brand.sjv.io/c/123/456/789")).toMatchObject({ needs_domain: true, network: "impact" });
  });
});

describe("resolveLink edge hosts", () => {
  it("keeps the store subdomain for myshopify.com and flags Social Snowball short links", async () => {
    const { resolveLink } = await import("../src/pipeline/resolve-link.js");
    expect(resolveLink("https://cool-socks.myshopify.com/?ref=abc")).toMatchObject({ domain: "cool-socks.myshopify.com" });
    expect(resolveLink("https://snwbl.io/brand-123")).toMatchObject({ needs_domain: true, network: "socialsnowball" });
  });
});
