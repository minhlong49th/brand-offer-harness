import * as cheerio from "cheerio";
import { describe, expect, it } from "vitest";
import { toRows } from "../src/export/csv.js";
import { trackingParams, withTracking } from "../src/export/tracking.js";
import { cleanName, decodeEntities, logoCandidates } from "../src/pipeline/brand-info.js";
import { checkAbout } from "../src/pipeline/validate.js";
import type { Offer } from "../src/schema.js";

describe("tracking on target_url", () => {
  it("copies the affiliate link's params when the link is on the brand domain", () => {
    const t = trackingParams("https://tophatters.co?sca_ref=11349317.uzvM5NON1cv4bNf&utm_source=x", "tophatters.co");
    expect(t).toEqual([["sca_ref", "11349317.uzvM5NON1cv4bNf"]]);
    expect(withTracking("https://tophatters.co/collections/sale?page=2", t))
      .toBe("https://tophatters.co/collections/sale?page=2&sca_ref=11349317.uzvM5NON1cv4bNf");
  });
  it("adds nothing for a link through another host", () => {
    expect(trackingParams("https://brand.sjv.io/c/1/2/3", "brand.com")).toEqual([]);
    expect(withTracking("https://brand.com/", [])).toBe("https://brand.com/");
  });
});

describe("brand name", () => {
  it("decodes entities, drops legal suffixes and symbols", () => {
    expect(decodeEntities("Tophatter&amp;#39;s Inc.")).toBe("Tophatter's Inc.");
    expect(cleanName("Tophatter&amp;#39;s Inc.")).toBe("Tophatter");
    expect(cleanName("RIWI® buildit")).toBe("RIWI buildit");
    expect(cleanName("Acme Co., Ltd.")).toBe("Acme");
    expect(cleanName("Bond &amp; Mason")).toBe("Bond & Mason");
    expect(cleanName("Inc.")).toBe("Inc.");
  });
  it("about check finds the brand name despite symbols", () => {
    const about = "RIWI buildit makes modular storage racks and shelving for garages and workshops across the United States. "
      + "Its steel frames bolt together without welding, so one person can build a rack in an afternoon and change the layout later as needs grow. "
      + "The range covers shelving units, wall racks and add-on bins, with parts sold separately for repairs.";
    expect(checkAbout(about, "RIWI® buildit").filter(x => x.includes("brand"))).toEqual([]);
  });
});

describe("csv target_url", () => {
  const offer = (o: Partial<Offer>): Offer => ({ kind: "deal", code: null, discount_type: "percent", value: 20, min_order: null,
    product: null, title: "20% Off Sitewide", ends: null, exclusive: false, target_url: "https://tophatters.co/collections/sale",
    first_order_only: false, ...o } as Offer);
  const brand = (affiliate_link: string) => ({ brand: "Tophatter", market: "US", brand_type: "dtc", categories: ["Home & Garden"],
    domain: "tophatters.co", affiliate_link, logo: null, about: null });
  it("adds tracking to deal pages, leaves home pages and code rows empty", () => {
    const { rows } = toRows([{ brand: brand("https://tophatters.co?sca_ref=1.abc"),
      offers: [offer({}), offer({ title: "Free Shipping", discount_type: "free_shipping", value: null, target_url: "https://www.tophatters.co/" }),
        offer({ kind: "code", code: "SAVE10", title: "10% Off Your Order", target_url: null })] }]);
    expect(rows.map(r => r.target_url)).toEqual(["https://tophatters.co/collections/sale?sca_ref=1.abc", "", ""]);
  });
  it("leaves target_url empty when the affiliate link has no tracking code to copy", () => {
    const { rows } = toRows([{ brand: brand("https://tophatter.sjv.io/c/1/2/3"), offers: [offer({})] }]);
    expect(rows[0]!.target_url).toBe("");
  });
});

describe("csv logo and about", () => {
  const offer = (o: Partial<Offer>): Offer => ({ kind: "deal", code: null, discount_type: "percent", value: 20, min_order: null,
    product: null, title: "20% Off Sitewide", ends: null, exclusive: false, target_url: null, first_order_only: false, ...o } as Offer);
  const brand = (market: string, existing: boolean) => ({ brand: "JenniBag", market, brand_type: "dtc", categories: ["Bags & Accessories"],
    domain: "jennibag.com", affiliate_link: "https://jennibag.com?sca_ref=1.abc", logo: "https://jennibag.com/logo.png",
    about: `JenniBag about ${market}`, existing });
  it("fills logo on the first row per brand and about on the first row per brand + market, also for brands seen before", () => {
    const { rows } = toRows([
      { brand: brand("US", true), offers: [offer({}), offer({ title: "Free Shipping", discount_type: "free_shipping", value: null })] },
      { brand: brand("UK", true), offers: [offer({})] },
    ]);
    expect(rows.map(r => r.logo)).toEqual(["https://jennibag.com/logo.png", "", ""]);
    expect(rows.map(r => r.about)).toEqual(["JenniBag about US", "", "JenniBag about UK"]);
  });
});

describe("logo candidates", () => {
  it("finds a header logo image", () => {
    const $ = cheerio.load(`<html><head><link rel="icon" href="/favicon.ico"></head><body><header><a class="header__heading-link">
      <img class="header__heading-logo" src="//cdn.shopify.com/s/files/logo.png?v=1&width=200"
      srcset="//cdn.shopify.com/s/files/logo.png?v=1&width=200 200w, //cdn.shopify.com/s/files/logo.png?v=1&width=400 400w"></a></header></body></html>`);
    const c = logoCandidates({ $, jsonld: [], home: "https://tophatters.co/" } as never);
    expect(c.map(x => x.source)).toContain("header_logo");
    expect(c.find(x => x.source === "header_logo")!.url).toBe("https://cdn.shopify.com/s/files/logo.png?v=1&width=400");
  });
});
