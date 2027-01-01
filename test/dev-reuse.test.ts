import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { cfg } from "../src/config.js";
import * as t from "../src/db/schema.js";
import { devReuseStatus, makeDevReuser, snapshotDev } from "../src/maintenance/dev-reuse.js";
import { reuseDev } from "../src/maintenance/reuse.js";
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
  await dev.db.insert(t.brands).values([brand("shop.com"), brand("gone.com"), brand("nomarket.com", { market: null }),
    brand("ran.com"), brand("never.com", { lastRunAt: null })]);
  await dev.db.insert(t.offers).values([
    offer("shop.com", "c1", { code: "SAVE10" }),
    offer("shop.com", "c2", { code: "NOPE", title: "15% Off w/Code", value: 15 }),
    offer("shop.com", "d1", { kind: "deal", discountType: "percent", value: 20, targetUrl: "https://shop.com/collections/sale",
      status: "brand_display", title: "20% Off Sale Items" }),
    offer("gone.com", "c1", { code: "NOPE" }),
    offer("nomarket.com", "c1", { code: "SAVE10" }),
    offer("ran.com", "c1", { code: "SAVE10" }),
  ]);
  return dev;
}

const link = (d: string) => `https://${d}/?sca_ref=1`;

describe("dev reuse inside the production worker", () => {
  it("takes one fixed snapshot of the dev database", async () => {
    const dev = await seedDev();
    const prod = await testDb();
    await prod.db.insert(t.runs).values({ id: "run-1" });
    await prod.db.insert(t.runItems).values({ runId: "run-1", link: link("ran.com") });

    const s = await snapshotDev(dev.db, prod.db, "2027-01-02");
    expect(s).toMatchObject({ taken: true, dev_brands: 4, pending: 2, rerun: 1, skipped: 1 });
    expect(s.reasons).toMatchObject({ market_missing: 1, already_in_prod: 1 });

    // Dữ liệu dev đổi sau lần chụp không vào danh sách.
    await dev.db.insert(t.brands).values(brand("later.com"));
    expect(await snapshotDev(dev.db, prod.db)).toMatchObject({ taken: false });
    expect((await devReuseStatus(prod.db)).by_status).toEqual({ pending: 2, rerun: 1, skipped: 1 });
    // reuse bằng lệnh không chạy song song với cách tự động.
    await expect(reuseDev(dev.db, prod.db, { dryRun: true })).rejects.toThrow(/dev_reuse/);
  });

  it("reuses a pending brand once, runs the rest in full, then stops looking up", async () => {
    const dev = await seedDev();
    const prod = await testDb();
    await snapshotDev(dev.db, prod.db, "2027-01-02");
    (cfg().queue as { out_dir: string }).out_dir = mkdtempSync(join(tmpdir(), "devreuse-"));
    const logs: string[] = [];
    const quiet = { info: (...a: unknown[]) => { logs.push(String(a.at(-1))); }, warn: () => {}, error: () => {} } as never;
    const r = makeDevReuser(prod.db, { fetcher: store(), today: () => "2027-01-02", log: quiet });

    expect(await r.tryReuse(link("nomarket.com"), "run-a")).toBeNull();   // đã xếp "rerun" lúc chụp
    expect(await r.tryReuse(link("other.com"), "run-a")).toBeNull();      // không có trong danh sách

    const res = await r.tryReuse(link("shop.com"), "run-a");
    expect(res?.published.map(o => o.code ?? o.title).sort()).toEqual(["20% Off Sale Items", "SAVE10"]);
    expect(res?.review[0]).toMatch(/^reused from dev database/);
    const [b] = await prod.db.select().from(t.brands).where(eq(t.brands.domain, "shop.com"));
    expect(b).toMatchObject({ about: ABOUT, market: "US" });
    expect(b!.lastRunAt!.getTime()).toBeGreaterThan(new Date("2027-01-01").getTime());
    const po = await prod.db.select().from(t.offers).where(eq(t.offers.domain, "shop.com"));
    expect(po.map(o => o.offerKey).sort()).toEqual(["c1", "d1"]);
    const [row] = await prod.db.select().from(t.devReuse).where(eq(t.devReuse.link, link("shop.com")));
    expect(row).toMatchObject({ status: "reused", runId: "run-a", offersKept: 2 });

    // Lần kiểm lại định kỳ sau này chạy đầy đủ.
    expect(await r.tryReuse(link("shop.com"), "run-b")).toBeNull();
    expect((await r.tryReuse(link("ran.com"), "run-a"))?.published.map(o => o.code)).toEqual(["SAVE10"]);
    expect(r.finished()).toBe(false);

    // Không mã nào còn chạy: chạy đầy đủ, và đây là brand cuối nên thôi tra cứu.
    expect(await r.tryReuse(link("gone.com"), "run-a")).toBeNull();
    const [gone] = await prod.db.select().from(t.devReuse).where(eq(t.devReuse.link, link("gone.com")));
    expect(gone).toMatchObject({ status: "rerun", reasons: ["recheck_none"] });
    expect(r.finished()).toBe(true);
    expect(logs.some(l => /dev reuse finished/.test(l))).toBe(true);
    expect(await r.tryReuse(link("shop.com"), "run-c")).toBeNull();
  }, 30_000);

  it("runs the brand in full when the recheck throws", async () => {
    const dev = await seedDev();
    const prod = await testDb();
    await snapshotDev(dev.db, prod.db, "2027-01-02");
    const quiet = { info: () => {}, warn: () => {}, error: () => {} } as never;
    const broken = (async () => { throw new Error("network down"); }) as never;
    const r = makeDevReuser(prod.db, { fetcher: broken, log: quiet });
    const res = await r.tryReuse(link("shop.com"), "run-a");
    expect(res).toBeNull();
    const [row] = await prod.db.select().from(t.devReuse).where(eq(t.devReuse.link, link("shop.com")));
    expect(["rerun"]).toContain(row!.status);
  }, 30_000);

  it("never reuses anything when no snapshot was taken", async () => {
    const prod = await testDb();
    const r = makeDevReuser(prod.db, { fetcher: store() });
    expect(await r.tryReuse(link("shop.com"), "run-a")).toBeNull();
    expect(r.finished()).toBe(true);
  });
});
