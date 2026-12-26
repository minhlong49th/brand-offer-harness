import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as t from "../src/db/schema.js";
import { pgStore } from "../src/db/store.js";
import { makeGateway } from "../src/llm/gateway.js";
import type { Fetcher } from "../src/pipeline/probe.js";
import { runBrand } from "../src/pipeline/run-brand.js";
import { fakeShopify } from "./fake-shopify.js";
import { testDb } from "./helpers-db.js";
import { scriptedModel } from "./llm-helpers.js";

const dir = mkdtempSync(join(tmpdir(), "cfg-"));
const cfgPath = join(dir, "harness.yaml");
writeFileSync(cfgPath, readFileSync("config/harness.yaml", "utf8").replace("enabled: false               # bật ở giai đoạn 2", "enabled: true"));
process.env.HARNESS_CONFIG = cfgPath;

const HOME = `<html lang="en"><head><title>SnoreStop</title><meta property="og:site_name" content="SnoreStop">
  <script>Shopify.shop="snorestop.myshopify.com"</script></head><body>
  <div class="announcement-bar">Use code SNORES10 for 10% off sitewide. Use code OLD20 for 20% off.</div></body></html>`;
const ABOUT = "SnoreStop makes natural, chewable tablets and sprays that help adults reduce snoring and sleep more quietly at night. "
  + "The formulas use homeopathic ingredients and are sold online across the United States for people and partners who want a calmer night. "
  + "The company has focused on simple, non-invasive snoring relief since it started.";

describe("runBrand with cart testing on", () => {
  it("publishes the code that works, holds the one the store rejects, and records both tests", async () => {
    const shop = fakeShopify({ codes: { SNORES10: { pct: 10 } } });
    const fetcher: Fetcher = async (url, opts) => {
      const p = new URL(url).pathname;
      if (p === "/") return new Response(HOME);
      if (p === "/meta.json") return Response.json({ myshopify_domain: "snorestop.myshopify.com", currency: "USD", name: "SnoreStop" });
      return shop.fetcher(url, opts);
    };
    const m = scriptedModel([{ about: ABOUT }, { categories: ["Health & Wellness"] }, { offers: [
      { kind: "code", code: "SNORES10", discount_type: "percent", value: 10, min_order: null, product: null, first_order_only: false, ends: null, quote: "Use code SNORES10 for 10% off sitewide" },
      { kind: "code", code: "OLD20", discount_type: "percent", value: 20, min_order: null, product: null, first_order_only: false, ends: null, quote: "Use code OLD20 for 20% off" },
    ] }]);
    const { db, pg } = await testDb();
    await db.insert(t.runs).values({ id: "r1" });
    const r = await runBrand("https://snorestop.com/?sca_ref=1", { fetcher, store: pgStore(db), runId: "r1", gateway: makeGateway({ model: m.model, sink: async () => {} }) });
    expect(r.published.map(o => [o.code, o.status, o.score])).toEqual([["SNORES10", "cart_ok", 1]]);
    expect(r.held.map(o => [o.code, o.score])).toEqual([["OLD20", 0]]);
    expect(r.review).toContain("OLD20: cart_failed_needs_review");
    const v = await db.select().from(t.verifications);
    expect(v.map(x => x.result).sort()).toEqual(["cart_failed", "cart_ok"]);
    expect(shop.cartQty()).toBe(0);
    await pg.close();
  }, 30000);
});
