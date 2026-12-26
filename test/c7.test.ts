import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { _resetConfig, cfg } from "../src/config.js";
import * as t from "../src/db/schema.js";
import { pgStore, type ScoredOffer } from "../src/db/store.js";
import { score } from "../src/pipeline/score.js";
import { thresholdReport } from "../src/report/thresholds.js";
import type { Candidate } from "../src/schema.js";
import { testDb } from "./helpers-db.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";
afterAll(() => { process.env.HARNESS_CONFIG = "config/harness.yaml"; _resetConfig(); });

const cand = (p: Partial<Candidate>): Candidate => ({ kind: "code", code: "A10", discount_type: "percent", value: 10, min_order: null, product: null,
  first_order_only: false, ends: null, target_url: null, source: "brand_site", status: "brand_display",
  evidence: { url: "https://a.com/", quote: "Use A10 for 10% off", fetched_at: "2020-01-01T00:00:00Z" }, ...p });
const scored = (c: Candidate, s: number, published: boolean, reasons: string[] = []): ScoredOffer =>
  ({ ...c, title: `${c.value}% Off`, exclusive: false, score: s, published, parts: { source: s }, reviewReasons: reasons });

describe("scoring weights from harness.yaml", () => {
  it("changes scores without code changes", () => {
    expect(score({ c: cand({}) }).score).toBe(0.7);
    expect(score({ c: cand({ source: "tenereteam", status: "cart_ok" }) }).score).toBe(0.75);
    const dir = mkdtempSync(join(tmpdir(), "w-"));
    const file = join(dir, "harness.yaml");
    writeFileSync(file, readFileSync("config/harness.yaml", "utf8").replace("brand_site: 0.70", "brand_site: 0.55"));
    process.env.HARNESS_CONFIG = file; _resetConfig();
    expect(score({ c: cand({}) }).score).toBe(0.55);
    process.env.HARNESS_CONFIG = "config/harness.yaml"; _resetConfig();
  });
});

describe("review decisions persist across runs", () => {
  it("keeps Long's approve with his edits, keeps a reject until the source page changes, records outcomes", async () => {
    const { db, pg } = await testDb();
    const store = pgStore(db);
    await db.insert(t.pages).values({ domain: "a.com", url: "https://a.com/", kind: "home", sha256: "v1" });
    const A = cand({});
    const B = cand({ code: "HINT15", value: 15, source: "tenereteam", status: "hint_only",
      evidence: { url: "https://www.tenereteam.com/a", quote: "15% off HINT15", fetched_at: "" } });
    const r1 = await store.saveOffers("r1", "a.com", [scored(A, 0.7, true), scored(B, 0.35, false, ["hint_only"])], 0.6);
    expect(r1.published.map(o => o.code)).toEqual(["A10"]);
    expect((await db.select().from(t.offers).where(eq(t.offers.code, "HINT15")))[0]).toMatchObject({ needsReview: true, reviewReasons: ["hint_only"] });

    // Long duyệt trong NocoDB: approve HINT15 và sửa thành 20%, reject A10.
    const [a] = await db.select().from(t.offers).where(eq(t.offers.code, "A10"));
    await db.update(t.offers).set({ decision: "approve", value: 20, title: "20% Off Sitewide", decidedAt: new Date() }).where(eq(t.offers.code, "HINT15"));
    await db.update(t.offers).set({ decision: "reject", decidedAt: new Date(), decidedSourceSha: a!.sourceSha }).where(eq(t.offers.code, "A10"));

    const r2 = await store.saveOffers("r2", "a.com", [scored(A, 0.7, true), scored(B, 0.35, false, ["hint_only"])], 0.6);
    expect(r2.published.map(o => [o.code, o.value, o.title])).toEqual([["HINT15", 20, "20% Off Sitewide"]]);
    expect(r2.held.map(o => o.code)).toEqual(["A10"]);
    expect(r2).toMatchObject({ approved: 1, rejected: 1 });
    const outcomes = await db.select().from(t.offerOutcomes);
    expect(outcomes.map(o => [o.source, o.outcome]).sort()).toEqual([["long_review", "broken"], ["long_review", "works"]]);

    // Lần chạy thứ ba: không ghi lại kết quả duyệt lần nữa; trang site brand đổi nên A10 được xét lại.
    await db.update(t.pages).set({ sha256: "v2" }).where(eq(t.pages.url, "https://a.com/"));
    const r3 = await store.saveOffers("r3", "a.com", [scored(A, 0.7, true)], 0.6);
    expect(r3.published.map(o => o.code)).toEqual(["A10"]);
    expect((await db.select().from(t.offers).where(eq(t.offers.code, "A10")))[0]!.decision).toBeNull();
    const [hint] = await db.select().from(t.offers).where(eq(t.offers.code, "HINT15"));
    expect(hint).toMatchObject({ active: false, published: false, decision: "approve" });
    const after = await db.select().from(t.offerOutcomes);
    expect(after.filter(o => o.source === "long_review")).toHaveLength(2);
    expect(after.filter(o => o.source === "gone_from_source")).toHaveLength(1);
    expect((await db.select().from(t.offerScores)).length).toBe(5);
    await pg.close();
  }, 30000);

  it("keeps Long's brand edits and logs threshold or weight changes", async () => {
    const { db, pg } = await testDb();
    const store = pgStore(db);
    const b = { domain: "a.com", brand: "A", affiliateLink: "https://a.com/", platform: "shopify", currency: "USD", market: null,
      brandType: "dtc", logo: null, about: null, categories: [], evidence: {}, notes: [], needsReview: true, reviewReasons: ["market_unknown"] };
    await store.saveBrand(b);
    await db.update(t.brands).set({ market: "UK", reviewed: true }).where(eq(t.brands.domain, "a.com"));
    await store.saveBrand({ ...b, market: "US" });
    expect((await store.getBrand("a.com"))).toMatchObject({ market: "UK", reviewed: true, needsReview: false });

    expect(await store.noteScoring(0.6, { ...cfg().scoring })).toBe(true);
    expect(await store.noteScoring(0.6, { ...cfg().scoring })).toBe(false);
    expect(await store.noteScoring(0.65, { ...cfg().scoring })).toBe(true);
    const h = await db.select().from(t.thresholdHistory);
    expect(h.map(x => [x.oldThreshold, x.threshold, x.reason])).toEqual([[null, 0.6, "first run"], [0.6, 0.65, "harness.yaml changed"]]);
    await pg.close();
  }, 30000);
});

describe("weekly threshold report", () => {
  it("buckets known outcomes, counts good offers held back, and proposes only with enough data", async () => {
    const { db, pg } = await testDb();
    const longAgo = new Date(Date.now() - 40 * 86400_000);
    let n = 0;
    const add = async (s: number, outcome: "works" | "broken", source = "cart_recheck") => {
      const [o] = await db.insert(t.offers).values({ domain: "a.com", kind: "code", code: `C${n++}`, discountType: "percent", value: 10,
        source: "brand_site", evidence: { url: "u", quote: "q", fetched_at: "" }, status: "brand_display", title: "x", score: s,
        published: s >= 0.6, offerKey: `k${n}` }).returning({ id: t.offers.id });
      await db.insert(t.offerScores).values({ offerId: o!.id, score: s, threshold: 0.6, published: s >= 0.6, source: "brand_site", parts: { source: s }, at: longAgo });
      await db.insert(t.offerOutcomes).values({ offerId: o!.id, outcome, source });
    };
    for (let i = 0; i < 120; i++) await add(0.7, i < 114 ? "works" : "broken");        // 95%
    for (let i = 0; i < 100; i++) await add(0.55, i < 92 ? "works" : "broken", "long_review"); // 92%
    const r = await thresholdReport(db, cfg());
    expect(r.known).toBe(220);
    expect(r.buckets.find(b => b.from === 0.7)).toMatchObject({ n: 120, works: 114 });
    expect(r.missedGood).toBe(92);
    expect(r.ready).toBe(true);
    expect(r.suggestion).toMatchObject({ threshold: 0, change: 100 });
    expect(r.markdown).toMatch(/Đề xuất: đổi publish_threshold sang 0/);
    await db.execute(sql`delete from offer_outcomes where id > 50`);
    const few = await thresholdReport(db, cfg());
    expect(few.ready).toBe(false);
    expect(few.markdown).toMatch(/Chưa đề xuất đổi/);
    await pg.close();
  }, 60000);
});
