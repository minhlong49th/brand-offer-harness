import { describe, expect, it } from "vitest";
import { memorySink } from "../src/db/sink.js";
import { BudgetError, makeGateway, type LlmCallRecord } from "../src/llm/gateway.js";
import { writeAbout } from "../src/pipeline/about.js";
import { pickCategories } from "../src/pipeline/categories.js";
import type { Page } from "../src/pipeline/collect-pages.js";
import { extractOffers } from "../src/pipeline/extract-offers.js";
import { snippets } from "../src/pipeline/snippets.js";
import { checkAbout } from "../src/pipeline/validate.js";
import { scriptedModel } from "./llm-helpers.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";
const ctx = () => ({ runId: "r1", domain: "snorestop.com", llmCalls: 0 });

const page = (text: string, url = "https://snorestop.com/"): Page => ({ url, kind: "home", text, sha256: "x", jsRendered: false });

describe("snippets", () => {
  it("keeps only text near promo signals", () => {
    const t = "a".repeat(1000) + " Use code SNORES10 for 10% off " + "b".repeat(1000);
    const s = snippets(t, 50);
    expect(s).toContain("SNORES10");
    expect(s.length).toBeLessThan(200);
    expect(snippets("Welcome to our shop, made in Ohio.")).toBe("");
  });
});

describe("extractOffers", () => {
  it("keeps offers whose quote and code are on the page, drops invented ones", async () => {
    const { model } = scriptedModel([{ offers: [
      { kind: "code", code: "SNORES10", discount_type: "percent", value: 10, min_order: null, product: null, first_order_only: false, ends: null, quote: "Use code SNORES10 for 10% off" },
      { kind: "code", code: "SAVE50", discount_type: "percent", value: 50, min_order: null, product: null, first_order_only: false, ends: null, quote: "Use code SNORES10 for 10% off" },
      { kind: "code", code: "FAKE20", discount_type: "percent", value: 20, min_order: null, product: null, first_order_only: false, ends: null, quote: "Use code FAKE20 today" },
      { kind: "deal", code: null, discount_type: "free_shipping", value: 5, min_order: 50, product: null, first_order_only: false, ends: null, quote: "Free shipping on orders over $50" },
      { kind: "deal", code: null, discount_type: "percent", value: 20, min_order: null, product: null, first_order_only: false, ends: "2020-01-01", quote: "Free shipping on orders over $50" },
    ] }]);
    const rec: LlmCallRecord[] = [];
    const gw = makeGateway({ model, modelName: "mock", sink: memorySink(rec) });
    const r = await extractOffers([page("Header. Use code SNORES10 for 10% off. Free shipping on orders over $50. Footer.")], "USD", gw, ctx(), "2026-12-26");
    expect(r.candidates.map(c => c.code ?? c.discount_type)).toEqual(["SNORES10", "free_shipping"]);
    expect(r.candidates[1]).toMatchObject({ value: null, min_order: 50, target_url: "https://snorestop.com/", status: "brand_display" });
    expect(r.dropped.map(d => d.reason)).toEqual(["code_not_in_quote", "quote_not_on_page", "expired"]);
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ step: "extract_offers", model: "mock", inputTokens: 100 });
  });

  it("does not call the model when no page has a promo signal", async () => {
    const { model, calls } = scriptedModel([{ offers: [] }]);
    const gw = makeGateway({ model, sink: async () => {} });
    const r = await extractOffers([page("Our story. Handmade in Ohio.")], "USD", gw, ctx());
    expect(r.skipped).toBe(true);
    expect(calls()).toBe(0);
  });

  it("reads twice and merges, dropping offers both passes returned", async () => {
    const o = (code: string | null, dt: string, value: number | null, quote: string) =>
      ({ kind: code ? "code" : "deal", code, discount_type: dt, value, min_order: null, product: null, first_order_only: false, ends: null, quote });
    const { model, calls } = scriptedModel([
      { offers: [o("SNORES10", "percent", 10, "Use code SNORES10 for 10% off")] },
      { offers: [o("SNORES10", "percent", 10, "Use code SNORES10 for 10% off"), o(null, "free_shipping", null, "Free shipping on orders over $50")] },
    ]);
    const rec: LlmCallRecord[] = [];
    const gw = makeGateway({ model, sink: memorySink(rec) });
    const r = await extractOffers([page("Use code SNORES10 for 10% off. Free shipping on orders over $50.")], "USD", gw, ctx(), "2026-12-26", 2);
    expect(calls()).toBe(2);
    expect(r.candidates.map(c => c.code ?? c.discount_type)).toEqual(["SNORES10", "free_shipping"]);
    expect(rec.map(x => x.step)).toEqual(["extract_offers", "extract_offers_2"]);
  });

  it("stops at max_calls_per_brand", async () => {
    const { model } = scriptedModel([{ offers: [] }]);
    const gw = makeGateway({ model, sink: async () => {} });
    const c = { ...ctx(), llmCalls: 8 };
    await expect(extractOffers([page("20% off today")], "USD", gw, c)).rejects.toBeInstanceOf(BudgetError);
  });
});

const GOOD = "SnoreStop makes natural, chewable tablets and sprays that help adults reduce snoring and sleep more quietly at night. "
  + "The formulas use homeopathic ingredients and are sold online across the United States for people and partners who want a calmer night. "
  + "The company has focused on simple, non-invasive snoring relief since it started.";

describe("about", () => {
  it("checks the rules Long approved", () => {
    expect(GOOD.length).toBeGreaterThanOrEqual(300);
    expect(checkAbout(GOOD, "SnoreStop")).toEqual([]);
    expect(checkAbout("SnoreStop sells pills.", "SnoreStop").length).toBeGreaterThan(0);
    expect(checkAbout(GOOD.replace("tablets", "tablets, use code SAVE10"), "SnoreStop")).toContain("mentions offers");
  });
  it("rewrites once, then gives up to review", async () => {
    const ok = scriptedModel([{ about: "Too short." }, { about: GOOD }]);
    const r1 = await writeAbout("SnoreStop", "source", makeGateway({ model: ok.model, sink: async () => {} }), ctx());
    expect(r1).toEqual({ about: GOOD, issues: [] });
    const bad = scriptedModel([{ about: "Too short." }, { about: "Still short." }]);
    const r2 = await writeAbout("SnoreStop", "source", makeGateway({ model: bad.model, sink: async () => {} }), ctx());
    expect(r2.about).toBeNull();
    expect(bad.calls()).toBe(2);
  });
});

describe("categories", () => {
  it("only accepts names from the brand_type group", async () => {
    const good = scriptedModel([{ categories: ["Health & Wellness"] }]);
    expect(await pickCategories("dtc", "SnoreStop", GOOD, ["Snore tablets"], makeGateway({ model: good.model, sink: async () => {} }), ctx()))
      .toEqual(["Health & Wellness"]);
    const bad = scriptedModel([{ categories: ["Fashion & Apparel"] }]);
    await expect(pickCategories("dtc", "X", null, [], makeGateway({ model: bad.model, sink: async () => {} }), ctx())).rejects.toThrow();
  });
});
