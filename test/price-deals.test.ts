import { describe, expect, it } from "vitest";
import { clean, priceDeals, productDiscount, wooPriceDeals } from "../src/pipeline/price-deals.js";
import { makeTitle } from "../src/pipeline/title.js";
import type { Fetcher } from "../src/pipeline/probe.js";

const v = (price: string, was: string | null, available = true) => ({ price, compare_at_price: was, available });

describe("productDiscount", () => {
  it("takes the largest discount over variants in stock, rounded down", () => {
    expect(productDiscount({ variants: [v("75.00", "100.00"), v("90.00", "100.00")] })).toEqual({ max: 25, min: 10, amount: 25 });
    expect(productDiscount({ variants: [v("10.00", "30.00", false), v("27.00", "30.00")] })).toEqual({ max: 10, min: 10, amount: 3 });
    expect(productDiscount({ variants: [v("20.00", null), v("20.00", "20.00")] })).toBeNull();
  });
});

describe("clean", () => {
  it("keeps short names and cuts long ones at a word", () => {
    expect(clean("Tennis Racquets")).toBe("Tennis Racquets");
    expect(clean("ACEMATE S1 Tennis Ball Machine with Remote Control and Battery").length).toBeLessThanOrEqual(40);
  });
});

describe("priceDeals", () => {
  const data: Record<string, unknown> = {
    "/collections.json?limit=250": { collections: [
      { title: "All", handle: "all", products_count: 50 },
      { title: "Tennis Racquets", handle: "tennis-racquets", products_count: 12 },
      { title: "Pickleball Paddles", handle: "pickleball-paddles", products_count: 8 },
      { title: "Grips", handle: "grips", products_count: 5 },
    ] },
    "/collections/tennis-racquets/products.json?limit=250": { products: [
      { title: "Pro Staff", handle: "pro-staff", variants: [v("125.00", "250.00")] },
      { title: "Blade 98", handle: "blade-98", variants: [v("200.00", "250.00")] },
      { title: "Speed", handle: "speed", variants: [v("199.00", null)] },
    ] },
    "/collections/pickleball-paddles/products.json?limit=250": { products: [
      { title: "Paddle A", handle: "a", variants: [v("75.00", "100.00")] },
      { title: "Paddle B", handle: "b", variants: [v("80.00", "100.00")] },
    ] },
    "/collections/grips/products.json?limit=250": { products: [{ title: "Grip", handle: "grip", variants: [v("5.00", "10.00")] }] },
    "/products.json?limit=250": { products: [
      { title: "Travel Bundle", handle: "travel-bundle", variants: [v("200.00", "400.00")] },
      { title: "Pro Staff", handle: "pro-staff", variants: [v("125.00", "250.00")] },
      { title: "Socks", handle: "socks", variants: [v("9.50", "10.00")] },
    ] },
  };
  const fetcher: Fetcher = async url => {
    const path = new URL(url).pathname + new URL(url).search;
    return path in data ? new Response(JSON.stringify(data[path])) : new Response("nf", { status: 404 });
  };

  it("makes up-to deals for collections and percent deals for the most discounted products", async () => {
    const r = await priceDeals("shop.com", fetcher, { maxCollections: 8, collectionDeals: 2, productDeals: 2, minPercent: 10 }, "2026-12-27T00:00:00Z");
    expect(r.candidates.map(c => [c.discount_type, c.value, c.product])).toEqual([
      ["up_to_percent", 50, "Tennis Racquets"],
      ["up_to_percent", 25, "Pickleball Paddles"],
      ["percent", 50, "Travel Bundle"],
      ["percent", 50, "Pro Staff"],
    ]);
    const first = r.candidates[0]!;
    expect(first).toMatchObject({ kind: "deal", source: "brand_site", status: "brand_display", target_url: "https://shop.com/collections/tennis-racquets" });
    expect(makeTitle(first, "US")).toBe("Up to 50% Off Tennis Racquets");
    expect(makeTitle(r.candidates[2]!, "US")).toBe("50% Off Travel Bundle");
  });

  it("skips collections with fewer than two discounted products and returns nothing when the store has no JSON", async () => {
    const r = await priceDeals("shop.com", fetcher, { maxCollections: 8, collectionDeals: 5, productDeals: 0, minPercent: 10 });
    expect(r.candidates.some(c => c.product === "Grips")).toBe(false);
    const none = await priceDeals("shop.com", async () => new Response("nf", { status: 404 }), { maxCollections: 8, collectionDeals: 2, productDeals: 2, minPercent: 10 });
    expect(none.candidates).toEqual([]);
  });
});

describe("priceDeals skips non-retail collections and products", () => {
  it("drops wholesale, warehouse and open-box items", async () => {
    const data: Record<string, unknown> = {
      "/collections.json?limit=250": { collections: [
        { title: "Wholesale Order Form", handle: "wholesale-products", products_count: 40 },
        { title: "Local China Warehouse", handle: "local-china-warehouse", products_count: 30 },
        { title: "Bags", handle: "bags", products_count: 5 } ] },
      "/collections/wholesale-products/products.json?limit=250": { products: [{ title: "A", handle: "a", variants: [v("5", "10")] }, { title: "B", handle: "b", variants: [v("5", "10")] }] },
      "/collections/local-china-warehouse/products.json?limit=250": { products: [{ title: "A", handle: "a", variants: [v("5", "10")] }, { title: "B", handle: "b", variants: [v("5", "10")] }] },
      "/collections/bags/products.json?limit=250": { products: [{ title: "Tote", handle: "tote", variants: [v("8", "10")] }, { title: "Duffel", handle: "duffel", variants: [v("7", "10")] }] },
      "/products.json?limit=250": { products: [
        { title: "OPEN BOX - Tile Set", handle: "open-box-tile-set", variants: [v("50", "100")] },
        { title: "Tote", handle: "tote", variants: [v("8", "10")] } ] },
    };
    const fetcher: Fetcher = async url => {
      const u = new URL(url); const path = u.pathname + u.search;
      return path in data ? new Response(JSON.stringify(data[path])) : new Response("nf", { status: 404 });
    };
    const r = await priceDeals("shop.com", fetcher, { maxCollections: 8, collectionDeals: 2, productDeals: 2, minPercent: 10 });
    expect(r.candidates.map(c => c.product)).toEqual(["Bags", "Tote"]);
  });
});

describe("priceDeals with menu collections and amounts", () => {
  const data: Record<string, unknown> = {
    "/collections.json?limit=250": { collections: [
      { title: "Big", handle: "big", products_count: 90 },
      { title: "Brackets", handle: "brackets", products_count: 4 } ] },
    "/collections/big/products.json?limit=250": { products: [{ title: "A", handle: "a", variants: [v("90", "100")] }, { title: "B", handle: "b", variants: [v("90", "100")] }] },
    "/collections/brackets/products.json?limit=250": { products: [{ title: "C", handle: "c", variants: [v("77", "100")] }, { title: "D", handle: "d", variants: [v("80", "100")] }] },
    "/products.json?limit=250": { products: [
      { title: "Travel Bundle", handle: "travel-bundle", variants: [v("276.00", "400.00")] },
      { title: "Socks", handle: "socks", variants: [v("6.00", "10.00")] } ] },
  };
  const fetcher: Fetcher = async url => {
    const u = new URL(url); const path = u.pathname + u.search;
    return path in data ? new Response(JSON.stringify(data[path])) : new Response("nf", { status: 404 });
  };
  it("reads menu collections first, even when they are small", async () => {
    const r = await priceDeals("shop.com", fetcher, { maxCollections: 1, collectionDeals: 1, productDeals: 0, minPercent: 10, navCollections: ["brackets"] });
    expect(r.candidates.map(c => c.product)).toEqual(["Brackets"]);
  });
  it("writes a dollar deal for big savings only when the store currency matches the market", async () => {
    const same = await priceDeals("shop.com", fetcher, { maxCollections: 0, collectionDeals: 0, productDeals: 2, minPercent: 10, sameCurrency: true, minAmount: 50 });
    expect(same.candidates.map(c => [c.discount_type, c.value, c.product])).toEqual([["percent", 40, "Socks"], ["amount", 124, "Travel Bundle"]]);
    expect(makeTitle(same.candidates[1]!, "US")).toBe("$124 Off Travel Bundle");
    const other = await priceDeals("shop.com", fetcher, { maxCollections: 0, collectionDeals: 0, productDeals: 2, minPercent: 10, sameCurrency: false });
    expect(other.candidates.map(c => c.discount_type)).toEqual(["percent", "percent"]);
  });
});

describe("wooPriceDeals", () => {
  const P = (name: string, slug: string, regular: number, price: number, cats: string[], cur = "USD") => ({
    name, permalink: `https://shop.com/product/${slug}/`, is_in_stock: true, on_sale: true,
    prices: { price: String(price), regular_price: String(regular), sale_price: String(price), currency_code: cur, currency_minor_unit: 2 },
    categories: cats.map((c, i) => ({ id: i, name: c, slug: c.toLowerCase().replace(/ /g, "-"), link: `https://shop.com/product-category/${c.toLowerCase().replace(/ /g, "-")}/` })),
  });
  const list = [
    P("Hoodie", "hoodie", 6000, 3000, ["Apparel"]),
    P("Tee", "tee", 2000, 1600, ["Apparel"]),
    P("Dorm Bundle &amp; Bedding", "dorm-bundle", 40000, 27600, ["Bundles"]),
    P("Wholesale Case", "wholesale-case", 10000, 1000, ["Wholesale"]),
  ];
  const fetcher: Fetcher = async url => url.includes("/wp-json/wc/store/v1/products") ? new Response(JSON.stringify(list)) : new Response("nf", { status: 404 });
  it("reads regular and sale prices in minor units, groups by category, and writes amounts only in the market currency", async () => {
    const r = await wooPriceDeals("shop.com", fetcher, { maxCollections: 0, collectionDeals: 2, productDeals: 2, minPercent: 10, minAmount: 50, marketCurrency: "USD" });
    expect(r.candidates.map(c => [c.discount_type, c.value, c.product])).toEqual([
      ["up_to_percent", 50, "Apparel"],
      ["percent", 50, "Hoodie"],
      ["amount", 124, "Dorm Bundle & Bedding"],
    ]);
    const cad = await wooPriceDeals("shop.com", fetcher, { maxCollections: 0, collectionDeals: 0, productDeals: 2, minPercent: 10, marketCurrency: "CAD" });
    expect(cad.candidates.map(c => c.discount_type)).toEqual(["percent", "percent"]);
  });
});
