import { describe, expect, it } from "vitest";
import { isVerified, toCsv, toRows } from "../src/export/csv.js";
import { codesIn, parseSlickdeals, slickdealsUrl } from "../src/pipeline/hints/slickdeals.js";
import type { Offer } from "../src/schema.js";

const now = new Date("2026-12-29T12:00:00Z");
const item = (title: string, desc: string, date = "Mon, 28 Dec 2026 10:00:00 +0000", link = "https://slickdeals.net/f/123-x") =>
  `<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate><description><![CDATA[${desc}]]></description></item>`;
const feed = (...items: string[]) => `<?xml version="1.0"?><rss><channel>${items.join("")}</channel></rss>`;

describe("Slickdeals RSS", () => {
  it("builds the search URL with q=", () => {
    expect(slickdealsUrl("Sephora")).toBe("https://slickdeals.net/newsearch.php?q=Sephora&searcharea=deals&rss=1");
  });
  it("reads codes and skips stop words", () => {
    expect(codesIn("*Extra 20% Off Sale Items *w/ promo code ENJOY20 at checkout")).toEqual(["ENJOY20"]);
    expect(codesIn("use code: **SAVE15** for free shipping, no code needed")).toEqual(["SAVE15"]);
    expect(codesIn("coupon FREE shipping")).toEqual([]);
  });
  it("keeps the store's posts, drops other stores, old posts and posts without the brand", () => {
    const dropped: string[] = [];
    const xml = feed(
      item("Sephora: Extra 20% Off Sale Items", "Extra 20% Off Sale Items w/ promo code ENJOY20 at checkout"),
      item("Sephora Sale: Up to 50% off Skincare", "No code needed"),
      item("$100 Sephora Gift Card at GiftCards.com", "use code ONTIME"),
      item("Sephora 30% off", "code OLD30", "Mon, 02 Nov 2026 10:00:00 +0000"),
      item("Ulta 25% off", "code ULTA25"),
    );
    const c = parseSlickdeals(xml, { brand: "Sephora", domain: "sephora.com" }, { now }, dropped);
    expect(c.map(x => [x.kind, x.code, x.discount_type, x.value])).toEqual([
      ["code", "ENJOY20", "percent", 20], ["deal", null, "up_to_percent", 50]]);
    expect(c.every(x => x.status === "hint_only" && x.source === "slickdeals")).toBe(true);
    expect(dropped.length).toBe(2);
  });
});

describe("Verified column", () => {
  const o = (x: Partial<Offer>): Offer => ({ kind: "code", code: "SAVE10", discount_type: "percent", value: 10, min_order: null, product: null,
    first_order_only: false, ends: null, target_url: null, source: "brand_site", status: "cart_ok", title: "10% Off Your Order",
    exclusive: false, score: 0.9, evidence: { url: "https://a.com/", quote: "q", fetched_at: now.toISOString() }, ...x } as Offer);
  it("is Y for cart-tested codes and deals seen on the brand's own site", () => {
    expect(isVerified(o({}))).toBe(true);
    expect(isVerified(o({ status: "hint_only", source: "slickdeals" }))).toBe(false);
    expect(isVerified(o({ kind: "deal", code: null, status: "brand_display" }))).toBe(true);
    expect(isVerified(o({ kind: "deal", code: null, status: "hint_only", source: "slickdeals" }))).toBe(false);
    const { rows } = toRows([{ brand: { brand: "A", market: "US", brand_type: "dtc", categories: ["Home & Garden"], domain: "a.com",
      affiliate_link: "https://a.com", logo: null, about: null }, offers: [o({})] }]);
    const csv = toCsv(rows).split("\n");
    expect(csv[0]!.split(",").at(-1)).toBe("Verified");
    expect(csv[1]!.split(",").at(-1)).toBe("Y");
  });
});
