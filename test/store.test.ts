import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as t from "../src/db/schema.js";
import { pgStore } from "../src/db/store.js";
import { makeGateway } from "../src/llm/gateway.js";
import type { Fetcher } from "../src/pipeline/probe.js";
import { runBrand } from "../src/pipeline/run-brand.js";
import { modelTitle } from "../src/pipeline/title-model.js";
import { testDb } from "./helpers-db.js";
import { scriptedModel } from "./llm-helpers.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

const HOME = `<html lang="en"><head><title>SnoreStop</title><meta property="og:site_name" content="SnoreStop">
  <script>Shopify.shop="snorestop.myshopify.com"</script></head><body>
  <div class="announcement-bar">Use code SNORES10 for 10% off sitewide</div><main>Natural snoring relief. Free gift with orders over $100.</main></body></html>`;
const fake: Fetcher = async url => {
  if (url === "https://snorestop.com/") return new Response(HOME);
  if (url === "https://snorestop.com/meta.json") return Response.json({ myshopify_domain: "snorestop.myshopify.com", currency: "USD", name: "SnoreStop" });
  return new Response("nf", { status: 404 });
};
const ABOUT = "SnoreStop makes natural, chewable tablets and sprays that help adults reduce snoring and sleep more quietly at night. "
  + "The formulas use homeopathic ingredients and are sold online across the United States for people and partners who want a calmer night. "
  + "The company has focused on simple, non-invasive snoring relief since it started.";
const OFFERS = { offers: [
  { kind: "code", code: "SNORES10", discount_type: "percent", value: 10, min_order: null, product: null, first_order_only: false, ends: null, quote: "Use code SNORES10 for 10% off sitewide" },
  { kind: "deal", code: null, discount_type: "other", value: null, min_order: 100, product: null, first_order_only: false, ends: null, quote: "Free gift with orders over $100" },
] };

describe("Postgres store and reruns", () => {
  it("saves a run, skips the model when pages are unchanged, adds Long's exclusive codes, keeps about for known brands", async () => {
    const { db, pg } = await testDb();
    const store = pgStore(db);
    await db.insert(t.runs).values([{ id: "r1" }, { id: "r2" }]);

    const first = scriptedModel([{ about: ABOUT }, { categories: ["Health & Wellness"] }, OFFERS, OFFERS, { title: "Free Gift on Orders $100+" }]);
    const r1 = await runBrand("https://snorestop.com/?sca_ref=1", { fetcher: fake, store, runId: "r1", gateway: makeGateway({ model: first.model, sink: async () => {} }) });
    expect(first.calls()).toBe(5);                        // two extraction passes
    expect(r1.published.map(o => o.title).sort()).toEqual(["10% Off Sitewide w/Code", "Free Gift on Orders $100+"]);
    const pages = await db.select().from(t.pages).where(eq(t.pages.domain, "snorestop.com"));
    expect(pages).toHaveLength(1);
    expect((await db.select().from(t.offerScores)).length).toBe(2);

    await db.insert(t.exclusiveCodes).values({ domain: "snorestop.com", code: "LONG15", discountType: "percent", value: 15, note: "from brand manager" });
    const second = scriptedModel([{ title: "Free Gift on Orders $100+" }]);
    const r2 = await runBrand("https://snorestop.com/?sca_ref=1", { fetcher: fake, store, runId: "r2", gateway: makeGateway({ model: second.model, sink: async () => {} }) });
    expect(second.calls()).toBe(1);                       // only the "other" title; about, categories and extraction reused
    expect(r2.review).toContain("pages unchanged, reused last offers");
    expect(r2.brand).toMatchObject({ about: ABOUT, categories: ["Health & Wellness"], existing: true });
    const ex = r2.published.find(o => o.code === "LONG15");
    expect(ex).toMatchObject({ exclusive: true, score: 1 });
    const saved = await db.select().from(t.offers).where(eq(t.offers.domain, "snorestop.com"));
    expect(saved.filter(o => o.published).length).toBe(3);
    await pg.close();
  }, 30000);

  it("model title never carries the code", async () => {
    const m = scriptedModel([{ title: "Use GIFT100 For A Free Gift" }]);
    const c = { kind: "code" as const, code: "GIFT100", discount_type: "other" as const, value: null, min_order: null, product: null,
      first_order_only: false, ends: null, target_url: null, source: "brand_site" as const, status: "brand_display" as const,
      evidence: { url: "https://a.com/", quote: "Use GIFT100 for a free gift", fetched_at: new Date().toISOString() } };
    expect(await modelTitle(c, "US", makeGateway({ model: m.model, sink: async () => {} }), { runId: "r", domain: "a.com", llmCalls: 0 })).toBeNull();
  });
});
