import { describe, expect, it } from "vitest";
import { memoryStore } from "../src/db/store.js";
import { makeGateway } from "../src/llm/gateway.js";
import { _resetRobots } from "../src/net/robots.js";
import { blockedBrandInfo, brandTypeFromText, nameFromTitle } from "../src/pipeline/blocked-brand.js";
import { _resetHintSpacing } from "../src/pipeline/hints/index.js";
import type { Fetcher } from "../src/pipeline/probe.js";
import { runBrand } from "../src/pipeline/run-brand.js";
import type { Candidate } from "../src/schema.js";
import { scriptedModel } from "./llm-helpers.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

// Trang chặn bot như ở lô 7 (equalweb.com, photoaistudio.com...): 403, có chữ, tên, logo và link, nhưng không phải của brand.
const BLOCK_PAGE = `<html lang="en-us"><head><title>Access denied</title><meta property="og:site_name" content="Cloudwall">
<meta property="og:image" content="https://blocked.example/logo.png"></head>
<body><h1>Access denied</h1><p>You do not have permission to access this site. Use code SAVE20 for 20% off.</p>
<a href="/sale">Sale</a><a href="/pages/shipping">Shipping</a></body></html>`;

const HITS = [
  { title: "Oxyflow | Home oxygen concentrators", url: "https://www.blocked.example/", snippet: "Shop portable oxygen concentrators for home and travel. Free shipping within the US on all orders." },
  { title: "About Oxyflow", url: "https://blocked.example/pages/about", snippet: "Oxyflow has sold home oxygen equipment online since 2012 and ships to all 50 states." },
  { title: "Oxyflow review", url: "https://reviews.example/oxyflow", snippet: "We tested the Oxyflow 5L concentrator from blocked.example for a month." },
];
const ABOUT = "Oxyflow sells portable and home oxygen concentrators online for people who need oxygen at home or while travelling. "
  + "The company has offered home oxygen equipment since 2012 and ships its products to customers in all 50 US states. "
  + "Its range covers small travel units and larger machines for everyday use at home.";

const exclusive: Candidate = { kind: "code", code: "LONG15", discount_type: "percent", value: 15, min_order: null, product: null,
  first_order_only: false, ends: null, target_url: null, source: "exclusive", status: "user_provided",
  evidence: { url: "https://blocked.example/", quote: "exclusive code LONG15 entered by long", fetched_at: new Date().toISOString() } };

describe("blocked-brand helpers", () => {
  it("takes the brand name from a search title and guesses the brand type from snippets", () => {
    expect(nameFromTitle("Oxyflow | Home oxygen concentrators")).toBe("Oxyflow");
    expect(nameFromTitle("Access denied")).toBeNull();
    expect(brandTypeFromText("Shop now. Free shipping on our products.")).toBe("dtc");
    expect(brandTypeFromText("Start your free trial. Pricing plans from $9 per month. No credit card.")).toBe("saas");
    expect(brandTypeFromText("A company.")).toBeNull();
  });

  it("returns nothing and asks for no search when search is not configured", async () => {
    const r = await blockedBrandInfo("blocked.example", { search: async () => { throw new Error("no"); }, configured: () => false });
    expect(r).toMatchObject({ name: null, text: "", ownHits: 0 });
    expect(r.review).toEqual(["blocked_search_skipped: search not configured"]);
  });
});

describe("runBrand when the homepage is blocked", () => {
  it("uses search results instead of the block page, keeps Long's code, and keeps old offers", async () => {
    _resetRobots(); _resetHintSpacing();
    const { model, prompts } = scriptedModel([{ about: ABOUT }, { categories: ["Health & Wellness"] }, { offers: [] }]);
    const urls: string[] = [];
    const fetcher: Fetcher = async url => {
      urls.push(url);
      const u = new URL(url);
      if (u.host === "blocked.example" && u.pathname === "/") return new Response(BLOCK_PAGE, { status: 403 });
      return new Response("nf", { status: 404 });
    };
    const queries: string[] = [];
    const search = async (q: string) => { queries.push(q); return q.startsWith("site:blocked.example") || q === '"blocked.example"' ? HITS : []; };
    const store = memoryStore({ exclusive: { "blocked.example": [exclusive] } });
    let keepMissing: boolean | undefined;
    const saveOffers = store.saveOffers.bind(store);
    store.saveOffers = async (r, d, o, t, opts) => { keepMissing = opts?.keepMissing; return saveOffers(r, d, o, t, opts); };

    const r = await runBrand("https://blocked.example/?ref=1", { fetcher, search, store, gateway: makeGateway({ model, sink: async () => {} }) });

    expect(queries.slice(0, 2)).toEqual(["site:blocked.example", '"blocked.example"']);
    expect(r.review).toContain("home_blocked: HTTP 403, brand info taken from search results");
    expect(r.brand).toMatchObject({ brand: "Oxyflow", market: "US", brand_type: "dtc", categories: ["Health & Wellness"], about: ABOUT });
    // Chữ của trang chặn không tới model; mô tả từ kết quả tìm kiếm thì có.
    expect(prompts.some(p => p.includes("Access denied") || p.includes("Cloudwall"))).toBe(false);
    expect(prompts[0]).toContain("Shop portable oxygen concentrators");
    // Không đọc logo, trang sale hay shipping trên site đang chặn.
    expect(urls.filter(u => new URL(u).host === "blocked.example").some(u => /logo|\/sale|shipping/.test(u))).toBe(false);
    expect(r.published.map(o => o.code)).toContain("LONG15");
    expect(keepMissing).toBe(true);
    const saved = store.saved.brands as { reviewReasons?: string[] }[];
    expect(saved.at(-1)?.reviewReasons).toContain("home_blocked");
  }, 30000);
});

describe("runBrand for a brand already in the DB without about", () => {
  it("writes the missing about on a later run and exports it", async () => {
    _resetRobots(); _resetHintSpacing();
    const { toRows } = await import("../src/export/csv.js");
    const fetcher: Fetcher = async url => new URL(url).host === "blocked.example" && new URL(url).pathname === "/"
      ? new Response(BLOCK_PAGE, { status: 403 }) : new Response("nf", { status: 404 });
    const store = memoryStore({ exclusive: { "blocked.example": [exclusive] } });
    // Lần 1: tìm kiếm không ra gì, brand được ghi với about trống.
    const m1 = scriptedModel([{ offers: [] }]);
    const r1 = await runBrand("https://blocked.example/?ref=1", { fetcher, store, search: async () => [], gateway: makeGateway({ model: m1.model, sink: async () => {} }) });
    expect(r1.review).toContain("about_skipped: no source text");
    expect((store.saved.brands as { about: string | null }[]).at(-1)?.about).toBeNull();
    // Lần 2: tìm kiếm có kết quả, about được viết dù brand đã có trong DB, và được xuất ra CSV.
    _resetRobots(); _resetHintSpacing();
    const m2 = scriptedModel([{ about: ABOUT }, { categories: ["Health & Wellness"] }, { offers: [] }]);
    const r2 = await runBrand("https://blocked.example/?ref=1", { fetcher, store, search: async () => HITS, gateway: makeGateway({ model: m2.model, sink: async () => {} }) });
    expect(r2.brand).toMatchObject({ existing: true, aboutNew: true, about: ABOUT, categories: ["Health & Wellness"] });
    const { rows } = toRows([{ brand: r2.brand!, offers: r2.published }]);
    expect(rows[0]!.about).toBe(ABOUT);
  }, 30000);
});
