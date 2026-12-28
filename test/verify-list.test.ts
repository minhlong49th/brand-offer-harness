import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCsv } from "../src/verify-list/csv.js";
import { readOffers } from "../src/verify-list/read.js";
import { verifyList } from "../src/verify-list/verify.js";
import { runVerify } from "../src/verify-list/index.js";
import type { Fetcher } from "../src/pipeline/probe.js";
import { fakeShopify } from "./fake-shopify.js";

const HOME = `<html lang="en"><head><script src="https://cdn.shopify.com/x.js"></script>
<script>Shopify.currency = {"active":"USD","rate":"1.0"};</script></head><body><h1>Shop</h1></body></html>`;

function store(): Fetcher {
  const s = fakeShopify({ currencyAfterLocalize: "USD", codes: { SAVE10: { pct: 10 } } });
  return async (url, opts) => {
    const u = new URL(url);
    const html = (b: string) => new Response(`<html><body>${b}</body></html>`, { status: 200, headers: { "content-type": "text/html" } });
    switch (u.pathname) {
      case "/": return new Response(HOME, { status: 200, headers: { "content-type": "text/html" } });
      case "/meta.json": return Response.json({ myshopify_domain: "shop.myshopify.com", currency: "USD" });
      case "/collections/sale": return html("<p>Winter sale: 20% off everything</p>");
      case "/collections/ended": return html("<p>Black Friday 25% off has ended</p>");
      case "/collections/quiet": return html("<p>Our picks</p>");
      case "/collections/quiet/products.json":
        return Response.json({ products: [{ title: "A", variants: [{ price: "70.00", compare_at_price: "100.00", available: true }] }] });
      case "/collections/old": return new Response("gone", { status: 404 });
      default: return s.fetcher(url, opts);
    }
  };
}

describe("parseCsv", () => {
  it("reads quoted cells, doubled quotes and semicolons", () => {
    expect(parseCsv('a;b\n"x;1";"say ""hi"""\n')).toEqual([["a", "b"], ["x;1", 'say "hi"']]);
  });
});

describe("readOffers", () => {
  it("maps importer columns and NocoDB/Sheet style headers", () => {
    const a = readOffers("brand,market,domain,kind,code,target_url,discount_type,value,title,ends\nX,US,shop.com,code,SAVE10,,% off,10,10% off,\n");
    expect(a.offers[0]).toMatchObject({ domain: "shop.com", kind: "code", code: "SAVE10", value: 10, market: "US" });
    const b = readOffers("Store URL,Coupon Code,Discount,Expiry\nhttps://www.shop.com/,SAVE10,10%,31/12/2026\nshop.com,,,\n");
    expect(b.offers[0]).toMatchObject({ domain: "shop.com", kind: "code", code: "SAVE10", value: 10, ends: "2026-12-31" });
    expect(b.offers[1]).toMatchObject({ kind: "deal", target_url: null });
  });
  it("takes the domain from target_url when there is no domain column", () => {
    expect(readOffers("type,link,value\ndeal,https://shop.com/collections/sale,20\n").offers[0]!.domain).toBe("shop.com");
  });
});

describe("verifyList", () => {
  const today = "2026-12-28";
  const row = (o: Partial<Parameters<typeof verifyList>[0][number]>) => ({
    row: 2, domain: "shop.com", market: "US", kind: "deal" as const, code: null, target_url: null, discount_type: "% off",
    value: null, min_order: null, product: null, title: "", ends: null, cells: [], ...o });

  it("tests codes in the cart and deals on their pages", async () => {
    const r = await verifyList([
      row({ row: 2, kind: "code", code: "SAVE10", value: 10 }),
      row({ row: 3, kind: "code", code: "NOPE" }),
      row({ row: 4, target_url: "https://shop.com/collections/sale", value: 20 }),
      row({ row: 5, target_url: "https://shop.com/collections/ended", value: 25 }),
      row({ row: 6, target_url: "https://shop.com/collections/quiet", value: 30 }),
      row({ row: 7, target_url: "https://shop.com/collections/quiet", value: 50 }),
      row({ row: 8, target_url: "https://shop.com/collections/old", value: 10 }),
      row({ row: 9, kind: "code", code: "OLD5", ends: "2026-01-01" }),
    ], { fetcher: store(), today });
    expect(r.map(x => [x.row, x.status])).toEqual([
      [2, "valid"], [3, "invalid"], [4, "valid"], [5, "expired"], [6, "valid"], [7, "not_on_page"], [8, "not_found"], [9, "expired"],
    ]);
  });

  it("marks a store that refuses as blocked and does not retry it", async () => {
    let n = 0;
    const f: Fetcher = async () => { n++; return new Response("no", { status: 403 }); };
    const r = await verifyList([row({ target_url: "https://shop.com/collections/sale", value: 20 })], { fetcher: f, today });
    expect(r[0]!.status).toBe("blocked");
    expect(n).toBeLessThan(5);
  });
});

describe("runVerify", () => {
  it("writes the original columns plus three result columns", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vl-"));
    const file = join(dir, "in.csv");
    writeFileSync(file, "Store,Coupon,Note\nshop.com,SAVE10,keep me\n");
    const { outDir } = await runVerify(file, { outDir: join(dir, "out"), fetcher: store(), log: () => {} });
    const out = parseCsv(readFileSync(join(outDir, "verified.csv"), "utf8"));
    expect(out[0]).toEqual(["Store", "Coupon", "Note", "verify_status", "verify_detail", "verified_at"]);
    expect(out[1]!.slice(0, 4)).toEqual(["shop.com", "SAVE10", "keep me", "valid"]);
  });
});
