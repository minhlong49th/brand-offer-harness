import { describe, expect, it } from "vitest";
import { toCsv, toRows, type BrandOut } from "../src/export/csv.js";
import { makeGateway } from "../src/llm/gateway.js";
import { dedupe } from "../src/pipeline/dedupe.js";
import { runBrand } from "../src/pipeline/run-brand.js";
import { score } from "../src/pipeline/score.js";
import { selectOffers } from "../src/pipeline/select.js";
import { makeTitle } from "../src/pipeline/title.js";
import type { Candidate, Offer } from "../src/schema.js";
import type { Fetcher } from "../src/pipeline/probe.js";
import { scriptedModel } from "./llm-helpers.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

const cand = (p: Partial<Candidate> = {}): Candidate => ({
  kind: "code", code: "SAVE10", discount_type: "percent", value: 10, min_order: null, product: null, first_order_only: false,
  ends: null, target_url: null, source: "brand_site", status: "brand_display",
  evidence: { url: "https://a.com/", quote: "Use code SAVE10", fetched_at: new Date().toISOString() }, ...p,
});
const offer = (p: Partial<Offer> = {}): Offer => ({ ...cand(p), title: "10% Off Sitewide w/Code", exclusive: false, score: 0.75, ...p });

describe("title", () => {
  it("builds titles from the template", () => {
    expect(makeTitle(cand(), "US")).toBe("10% Off Sitewide w/Code");
    expect(makeTitle(cand({ kind: "deal", code: null, discount_type: "free_shipping", value: null, min_order: 50 }), "UK")).toBe("Free Shipping on Orders £50+");
    expect(makeTitle(cand({ discount_type: "amount", value: 5, first_order_only: true }), "AU")).toBe("A$5 Off Your First Order w/Code");
    expect(makeTitle(cand({ discount_type: "other", value: null }), "US")).toBeNull();
    expect(makeTitle(cand({ product: "x".repeat(80) }), "US")!.length).toBeLessThanOrEqual(60);
  });
});

describe("dedupe and score", () => {
  it("merges the same offer and keeps the stronger source", () => {
    const out = dedupe([cand({ source: "hotdeals" }), cand({ code: "save10" }), cand({ code: "OTHER" })]);
    expect(out).toHaveLength(2);
    expect(out[0]!.c.source).toBe("brand_site");
    expect(out[0]!.sources.size).toBe(2);
  });
  it("follows the score table", () => {
    expect(score({ c: cand() }).score).toBe(0.75);                         // brand site + fresh page
    expect(score({ c: cand({ source: "hotdeals" }), secondSource: true }).score).toBe(0.55);
    expect(score({ c: cand({ source: "hotdeals", status: "cart_ok" }), verifyMethod: "api" }).score).toBe(0.8);
    expect(score({ c: cand({ ends: "2020-01-01" }) }).score).toBe(0);
    expect(score({ c: cand({ status: "cart_failed" }) })).toMatchObject({ score: 0, review: "cart_failed_needs_review" });
    expect(score({ c: cand({ source: "exclusive" }) }).score).toBe(1);
  });
});

describe("select", () => {
  it("keeps at most max_offers and max_codes, threshold first", () => {
    const many = Array.from({ length: 10 }, (_, i) => offer({ code: `C${i}`, score: 0.9 - i * 0.01 }));
    const deals = [offer({ kind: "deal", code: null, discount_type: "free_shipping", value: null, score: 0.7 }), offer({ score: 0.4, code: "LOW" })];
    const { published, held } = selectOffers([...many, ...deals], 0.6, 8, 5);
    expect(published.filter(o => o.kind === "code")).toHaveLength(5);
    expect(published.some(o => o.discount_type === "free_shipping")).toBe(true);
    expect(held.some(o => o.code === "LOW")).toBe(true);
  });
});

const B: BrandOut = { brand: "SnoreStop", market: "US", brand_type: "dtc", categories: ["Health & Wellness"], domain: "snorestop.com",
  affiliate_link: "https://snorestop.com/?sca_ref=1", logo: "https://cdn.shopify.com/logo.png", about: "About text." };

describe("csv", () => {
  it("writes 18 importer columns plus Verified, logo and about only on the first row, labels and yes/no", () => {
    const { rows, errors } = toRows([{ brand: B, offers: [offer({ exclusive: true }),
      offer({ kind: "deal", code: null, discount_type: "free_shipping", value: null, min_order: 50, target_url: "https://snorestop.com/", title: "Free Shipping on Orders $50+" })] }]);
    expect(errors).toEqual([]);
    expect(rows[0]!.logo).toBe(B.logo);
    expect(rows[1]!.logo).toBe("");
    expect(rows[1]!.about).toBe("");
    expect(rows[0]!.discount_type).toBe("% off");
    expect(rows[0]!.exclusive).toBe("yes");
    expect(rows[1]!.exclusive).toBe("");
    const csv = toCsv(rows);
    expect(csv.split("\n")[0]!.split(",")).toHaveLength(19);
  });
  it("flags rows the importer would reject", () => {
    const { errors } = toRows([{ brand: { ...B, categories: ["Fashion"] }, offers: [offer({ title: "Use SAVE10 now" })] }]);
    expect(errors[0]!.issues).toEqual(expect.arrayContaining(["category Fashion", "title contains code"]));
  });
});

describe("runBrand end to end with a fake site and a scripted model", () => {
  const HOME = `<html lang="en"><head><title>SnoreStop</title><meta property="og:site_name" content="SnoreStop">
    <script>Shopify.shop="snorestop.myshopify.com"</script></head><body>
    <div class="announcement-bar">Use code SNORES10 for 10% off sitewide</div><main>Natural snoring relief. Free shipping on orders over $50.</main></body></html>`;
  const fake: Fetcher = async url => {
    if (url === "https://snorestop.com/") return new Response(HOME);
    if (url === "https://snorestop.com/meta.json") return Response.json({ myshopify_domain: "snorestop.myshopify.com", currency: "USD", name: "SnoreStop" });
    return new Response("nf", { status: 404 });
  };
  const ABOUT = "SnoreStop makes natural, chewable tablets and sprays that help adults reduce snoring and sleep more quietly at night. "
    + "The formulas use homeopathic ingredients and are sold online across the United States for people and partners who want a calmer night. "
    + "The company has focused on simple, non-invasive snoring relief since it started.";
  it("produces publishable offers and a CSV that passes validation", async () => {
    const { model } = scriptedModel([
      { about: ABOUT },
      { categories: ["Health & Wellness"] },
      { offers: [
        { kind: "code", code: "SNORES10", discount_type: "percent", value: 10, min_order: null, product: null, first_order_only: false, ends: null, quote: "Use code SNORES10 for 10% off sitewide" },
        { kind: "deal", code: null, discount_type: "free_shipping", value: null, min_order: 50, product: null, first_order_only: false, ends: null, quote: "Free shipping on orders over $50" },
      ] },
    ]);
    const r = await runBrand("https://snorestop.com/collections/all?sca_ref=1", { fetcher: fake, gateway: makeGateway({ model, sink: async () => {} }) });
    expect(r.brand).toMatchObject({ market: "US", brand_type: "dtc", categories: ["Health & Wellness"], about: ABOUT });
    expect(r.published.map(o => o.title).sort()).toEqual(["10% Off Sitewide w/Code", "Free Shipping on Orders $50+"]);
    expect(r.review).toContain("only 2 offers published, need 3");
    const { errors } = toRows([{ brand: r.brand!, offers: r.published }]);
    expect(errors).toEqual([]);
  });
});
