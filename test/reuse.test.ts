import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { cfg } from "../src/config.js";
import { checkDbName } from "../src/db/client.js";
import * as t from "../src/db/schema.js";
import { assertDifferentDbs, reuseDev, seedProd, staticReasons, usableOffers } from "../src/maintenance/reuse.js";
import { testDb } from "./helpers-db.js";
import { store } from "./fake-store-list.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

const ABOUT = "Shop Co makes simple everyday shoes for adults who walk a lot and want comfort without a heavy sole. "
  + "The pairs use recycled knit uppers and cushioned insoles, and they ship across the United States from a small warehouse. "
  + "The company started in a garage and still designs and tests every pair in house.";

const brand = (domain: string, over: Partial<typeof t.brands.$inferInsert> = {}): typeof t.brands.$inferInsert => ({
  domain, brand: "Shop Co", affiliateLink: `https://${domain}/?sca_ref=1`, platform: "shopify", currency: "USD", market: "US",
  brandType: "dtc", logo: `https://${domain}/logo.png`, about: ABOUT, categories: ["Shoes"], lastRunAt: new Date("2026-12-30T00:00:00Z"), ...over,
});
const ev = (url: string, quote: string) => ({ url, quote, fetched_at: "2026-12-30T00:00:00Z" });
const offer = (domain: string, key: string, over: Partial<typeof t.offers.$inferInsert>): typeof t.offers.$inferInsert => ({
  domain, offerKey: key, kind: "code", code: null, discountType: "percent", value: 10, minOrder: null, product: null, firstOrderOnly: false,
  ends: null, targetUrl: null, source: "brand_site", evidence: ev(`https://${domain}/`, key), status: "cart_ok", title: "10% Off Sitewide w/Code",
  exclusive: false, score: 0.8, published: true, active: true, ...over,
});

async function seedDev() {
  const dev = await testDb();
  await dev.db.insert(t.brands).values([brand("shop.com"), brand("nomarket.com", { market: null }), brand("short.com", { about: "Too short." })]);
  await dev.db.insert(t.offers).values([
    offer("shop.com", "c1", { code: "SAVE10" }),
    offer("shop.com", "c2", { code: "NOPE", title: "15% Off w/Code", value: 15 }),
    offer("shop.com", "d1", { kind: "deal", discountType: "percent", value: 20, targetUrl: "https://shop.com/collections/sale",
      status: "brand_display", title: "20% Off Sale Items" }),
    offer("shop.com", "d2", { kind: "deal", discountType: "percent", value: 30, targetUrl: "https://shop.com/collections/sale",
      source: "goodshop", status: "hint_only", title: "30% Off Everything" }),
    offer("shop.com", "c3", { code: "OLD5", title: "5% Off w/Code", value: 5, decision: "reject" }),
    offer("nomarket.com", "c1", { code: "SAVE10" }),
  ]);
  await dev.db.insert(t.exclusiveCodes).values({ domain: "shop.com", code: "LONG20", discountType: "percent", value: 20 });
  await dev.db.insert(t.thresholdHistory).values({ threshold: 0.6, scoring: { a: 1 }, reason: "first run" });
  return dev;
}

describe("env guard", () => {
  it("stops when DATABASE_URL names another database than HARNESS_DB_NAME", () => {
    expect(() => checkDbName("postgres://u:p@h:5432/harness", "harness_prod")).toThrow(/harness_prod/);
    expect(() => checkDbName("postgres://u:p@h:5432/harness_prod", "harness_prod")).not.toThrow();
    expect(() => checkDbName("postgres://u:p@h:5432/harness", undefined)).not.toThrow();
    try { checkDbName("postgres://u:secretpw@h:5432/harness", "harness_prod"); } catch (e) { expect(String(e)).not.toContain("secretpw"); }
  });
  it("refuses to copy a database onto itself", async () => {
    const a = await testDb();
    await expect(assertDifferentDbs(a.db, a.db)).rejects.toThrow(/cùng là database/);
  });
});

describe("reuse dev data for production", () => {
  it("sorts brands by what is missing", async () => {
    const dev = await seedDev();
    const rows = await dev.db.select().from(t.brands);
    const offers = await dev.db.select().from(t.offers);
    const by = (d: string) => staticReasons(rows.find(r => r.domain === d)!, usableOffers(offers.filter(o => o.domain === d), "2027-01-01"));
    expect(by("shop.com")).toEqual([]);
    expect(by("nomarket.com")).toEqual(["market_missing"]);
    expect(by("short.com")).toEqual(["about_rules", "no_offers"]);
    expect(usableOffers(offers.filter(o => o.domain === "shop.com"), "2027-01-01").map(o => o.offerKey).sort()).toEqual(["c1", "c2", "d1"]);
  });

  it("seeds Long's data, rechecks offers, writes brands, offers and a reuse run, and remembers decisions", async () => {
    const dev = await seedDev();
    const prod = await testDb();
    const seeded = await seedProd(dev.db, prod.db);
    expect(seeded).toMatchObject({ exclusive_codes: 1, threshold_history: 1, reviewed_brands: 0, decided_offers: 1 });
    expect(await seedProd(dev.db, prod.db)).toMatchObject({ exclusive_codes: 0, threshold_history: 0, decided_offers: 0 });

    const out = mkdtempSync(join(tmpdir(), "reuse-"));
    (cfg().queue as { out_dir: string }).out_dir = out;
    const dry = await reuseDev(dev.db, prod.db, { dryRun: true, today: "2027-01-01", fetcher: store() });
    expect(dry).toMatchObject({ dev_brands: 3, static_rerun: 2, checked: 0, reused: 0, run_id: null });
    expect(await prod.db.select().from(t.runs)).toHaveLength(0);
    expect(existsSync(join(out, "reuse", "state.json"))).toBe(false);

    const r = await reuseDev(dev.db, prod.db, { today: "2027-01-01", fetcher: store() });
    expect(r).toMatchObject({ static_rerun: 2, checked: 1, reused: 1, rerun_after_recheck: 0 });
    expect(r.reasons).toMatchObject({ market_missing: 1, about_rules: 1, no_offers: 1 });

    const [b] = await prod.db.select().from(t.brands).where(eq(t.brands.domain, "shop.com"));
    expect(b).toMatchObject({ about: ABOUT, logo: "https://shop.com/logo.png", market: "US" });
    const po = await prod.db.select().from(t.offers).where(eq(t.offers.domain, "shop.com"));
    expect(po.map(o => `${o.offerKey}:${o.status}:${o.published}`).sort()).toEqual(["c1:cart_ok:true", "c3:cart_ok:true", "d1:brand_display:true"]);
    expect(po.find(o => o.offerKey === "c3")!.decision).toBe("reject");   // chỉ là offer Long đã reject, chép ở seed-prod
    const [run] = await prod.db.select().from(t.runs);
    expect(run).toMatchObject({ source: "reuse", status: "done" });
    const csv = readFileSync(join(out, run!.id, "offers.csv"), "utf8").trim().split("\n");
    expect(csv).toHaveLength(3);
    expect(csv[1]).toContain("https://shop.com/logo.png");
    expect(csv.join("\n")).toContain("SAVE10");
    expect(csv.join("\n")).not.toContain("NOPE");
    expect(readFileSync(join(out, "reuse", "rerun-links.txt"), "utf8").trim().split("\n").sort())
      .toEqual(["https://nomarket.com/?sca_ref=1", "https://short.com/?sca_ref=1"]);

    // Lần gọi sau không làm lại brand đã quyết định hay đã có ở production.
    const again = await reuseDev(dev.db, prod.db, { today: "2027-01-01", fetcher: store() });
    expect(again).toMatchObject({ already_in_prod: 1, decided_before: 2, checked: 0, reused: 0, run_id: null });
    expect(await prod.db.select().from(t.runs)).toHaveLength(1);
  }, 30_000);
});
