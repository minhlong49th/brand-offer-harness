import { beforeEach, describe, expect, it } from "vitest";
import { collectHints, _resetHintSpacing } from "../src/pipeline/hints/index.js";
import { goodshopUrl, parseGoodshop } from "../src/pipeline/hints/goodshop.js";
import type { Fetcher } from "../src/pipeline/probe.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

const page = (offers: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Store",
  name: "Sephora", makesOffer: offers })}</script><script type="application/ld+json">{not json</script></head>
  <body><div class="coupon"><button data-clipboard-text="HIDDENBTN">Get code</button></div></body></html>`;

describe("parseGoodshop", () => {
  it("reads codes from the page's JSON-LD only, drops expired and duplicate codes", () => {
    const html = page([
      { "@type": "Offer", name: "$10 off $45 order", description: "For VIB and Rouge members", discountCode: "BYCAUDALIE" },
      { "@type": "Offer", name: "20% off sitewide", discountCode: "SAVE20", validThrough: "2027-01-31" },
      { "@type": "Offer", name: "15% off", discountCode: "OLD15", validThrough: "2026-11-30" },
      { "@type": "Offer", name: "20% off sitewide again", discountCode: "save20" },
      { "@type": "Offer", name: "Free shipping on all orders" },
    ]);
    const c = parseGoodshop(goodshopUrl("sephora.com"), html, "2026-12-27");
    expect(c.map(x => x.code)).toEqual(["BYCAUDALIE", "SAVE20"]);
    expect(c[0]).toMatchObject({ kind: "code", discount_type: "amount", value: 10, min_order: 45, source: "goodshop", status: "hint_only" });
    expect(c[1]).toMatchObject({ discount_type: "percent", value: 20, ends: "2027-01-31" });
    expect(c.some(x => x.code === "HIDDENBTN")).toBe(false);
    expect(c[0]!.evidence.url).toBe("https://www.goodshop.com/coupons/sephora.com");
  });
});

describe("collectHints with Goodshop", () => {
  beforeEach(() => _resetHintSpacing());
  it("opens the store's Goodshop page by its domain, needs no search, and skips a missing page quietly", async () => {
    const asked: string[] = [];
    const fetcher: Fetcher = async url => {
      asked.push(url);
      if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\n");
      if (url === "https://www.goodshop.com/coupons/sephora.com") return new Response(page([{ name: "20% off", discountCode: "SAVE20" }]));
      return new Response("nf", { status: 404 });
    };
    const noSearch = async () => [];
    const r = await collectHints("Sephora", "sephora.com", fetcher, { search: noSearch, sleep: async () => {} });
    expect(r.candidates.map(x => x.code)).toEqual(["SAVE20"]);
    expect(r.review).toContain("goodshop: 1 codes from structured data, unverified");
    const r2 = await collectHints("Tiny", "tiny-shop.com", fetcher, { search: noSearch, sleep: async () => {} });
    expect(r2.candidates).toEqual([]);
    expect(r2.review.some(x => x.startsWith("goodshop"))).toBe(false);
    expect(asked.every(u => !u.includes("simplycodes") && !u.includes("worthepenny"))).toBe(true);
  });
});
