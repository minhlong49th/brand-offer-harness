import { readFileSync } from "node:fs";
import { MockLanguageModelV2 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";
import { makeGateway } from "../src/llm/gateway.js";
import { _resetRobots, parseRobots, pathAllowed, robotsAllows } from "../src/net/robots.js";
import { search } from "../src/net/search.js";
import { _resetHintSpacing, collectHints, HINT_SITES } from "../src/pipeline/hints/index.js";
import { LayoutError, parseHintPage } from "../src/pipeline/hints/parse.js";
import type { Fetcher } from "../src/pipeline/probe.js";
import { recheckSources } from "../src/pipeline/recheck.js";
import { allowedForTopup, topup } from "../src/pipeline/topup-agent.js";
import type { Candidate } from "../src/schema.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";
const SAMPLE = readFileSync("test/fixtures/hints/sample.html", "utf8");
const tenere = HINT_SITES.find(s => s.site === "tenereteam")!;

describe("search", () => {
  it("reads Brave and Serper results and drops affiliate links and disabled coupon sites", async () => {
    process.env.SEARCH_API_KEY = "k"; process.env.SERPER_API_KEY = "k";
    const seen: string[] = [];
    const f: Fetcher = async (url, opts) => {
      seen.push(`${url.split("?")[0]} ${JSON.stringify(opts?.headers ?? {})}`);
      const results = [{ title: "A", url: "https://snorestop.com/pages/offers", description: "10% off" },
        { title: "B", url: "https://www.simplycodes.com/store/snorestop" }, { title: "C", url: "https://www.awin1.com/cread.php?x=1" },
        { title: "D", url: "https://snorestop.com/?sca_ref=9" }];
      return url.includes("brave") ? Response.json({ web: { results } }) : Response.json({ organic: results.map(r => ({ ...r, link: r.url })) });
    };
    expect((await search("snorestop coupon", { fetcher: f, provider: "brave" })).map(h => h.url)).toEqual(["https://snorestop.com/pages/offers"]);
    expect((await search("snorestop coupon", { fetcher: f, provider: "serper" })).map(h => h.url)).toEqual(["https://snorestop.com/pages/offers"]);
    expect(seen[0]).toContain("X-Subscription-Token");
    await expect(search("x", { fetcher: f, provider: "tavily" })).rejects.toThrow(/not wired/);
  });
});

describe("Long's coupon prompt", () => {
  it("fills the brand, the offer limit and the disabled sites, and drops repo notes", async () => {
    const { loadPrompt } = await import("../src/llm/prompts.js");
    const p = loadPrompt("topup-long", { brand: "SnoreStop", domain: "snorestop.com", want: "15", disabled: "simplycodes.com, worthepenny.com", have: "none", today: "2026-12-27" });
    expect(p).toContain("BRAND URL:** https://snorestop.com/");
    expect(p).toContain("find up to 15 publicly available");
    expect(p).toContain("Do not use these sites: simplycodes.com, worthepenny.com.");
    expect(p).not.toContain("<!--");
    expect(p).not.toMatch(/\{\{\w+\}\}/);
    expect(p).not.toMatch(/SimplyCodes \(simplycodes/);
  });
});

describe("searchProvider", () => {
  it("reads the provider name even with a comment, quotes or capitals left in .env", async () => {
    const { searchProvider } = await import("../src/net/search.js");
    expect(searchProvider("brave                              # brave (mặc định) | serper")).toBe("brave");
    expect(searchProvider('"Serper"')).toBe("serper");
    expect(searchProvider("")).toBe("brave");
    expect(searchProvider(undefined)).toBe("brave");
  });
});

describe("robots.txt", () => {
  it("follows Disallow rules for all agents", async () => {
    const rules = parseRobots("User-agent: *\nDisallow: /out/\nDisallow: /*?ref=\n\nUser-agent: Googlebot\nDisallow: /");
    expect(rules).toEqual(["/out/", "/*?ref="]);
    expect(pathAllowed("/out/123", rules)).toBe(false);
    expect(pathAllowed("/store/snorestop", rules)).toBe(true);
    _resetRobots();
    const f: Fetcher = async () => new Response("User-agent: *\nDisallow: /go/");
    expect(await robotsAllows("https://www.tenereteam.com/go/x", f)).toBe(false);
  });
});

describe("hint page parser", () => {
  it("keeps only codes shown in the HTML, skips hidden, masked and expired codes", () => {
    const c = parseHintPage(tenere, "https://www.tenereteam.com/snorestop-coupons", SAMPLE, "snorestop.com", "2026-12-26");
    expect(c.filter(x => x.kind === "code").map(x => x.code)).toEqual(["SNORE15", "TEN60"]);
    expect(c.find(x => x.code === "SNORE15")).toMatchObject({ discount_type: "percent", value: 15, ends: "2099-12-31", source: "tenereteam", status: "hint_only" });
    expect(c.find(x => x.code === "TEN60")).toMatchObject({ discount_type: "amount", value: 10, min_order: 60 });
    expect(c.find(x => x.discount_type === "free_shipping")).toMatchObject({ kind: "deal", target_url: "https://snorestop.com/" });
    expect(c.some(x => x.code === "SECRET20" || x.code === "OLD30")).toBe(false);
  });
  it("fails loudly when the layout is unknown", () => {
    expect(() => parseHintPage(tenere, "https://www.tenereteam.com/x", "<html><body><p>New design</p></body></html>", "a.com")).toThrow(LayoutError);
  });
});

describe("collectHints", () => {
  beforeEach(() => { _resetRobots(); _resetHintSpacing(); });
  it("finds the brand page by search, respects robots.txt and spacing, never opens disabled sites", async () => {
    const urls: string[] = [];
    const sleeps: number[] = [];
    const f: Fetcher = async url => {
      urls.push(url);
      if (url.endsWith("/robots.txt")) return new Response(url.includes("hotdeals") ? "User-agent: *\nDisallow: /coupons/" : "");
      return new Response(SAMPLE);
    };
    const s: typeof search = async q => q.includes("tenereteam")
      ? [{ title: "SnoreStop Coupons", url: "https://www.tenereteam.com/snorestop-coupons", snippet: "" }]
      : [{ title: "SnoreStop promo codes", url: "https://www.hotdeals.com/coupons/snorestop", snippet: "" }];
    const r = await collectHints("SnoreStop", "snorestop.com", f, { search: s, sleep: async ms => { sleeps.push(ms); } });
    expect(r.candidates.map(x => x.code).filter(Boolean)).toEqual(["SNORE15", "TEN60"]);
    expect(r.review.join(" ")).toMatch(/hotdeals: robots.txt disallows/);
    expect(urls).not.toContain("https://www.hotdeals.com/coupons/snorestop");
    expect(urls.some(u => /\/\/(www\.)?simplycodes\.com|worthepenny/.test(u))).toBe(false);
  });
});

describe("recheckSources", () => {
  const cand = (p: Partial<Candidate>): Candidate => ({ kind: "code", code: "A10", discount_type: "percent", value: 10, min_order: null, product: null,
    first_order_only: false, ends: null, target_url: null, source: "topup", status: "hint_only",
    evidence: { url: "https://blog.example/post", quote: "Use code A10 for 10% off", fetched_at: "" }, ...p });
  it("keeps offers whose quote and code are on the page, drops the rest", async () => {
    const f: Fetcher = async () => new Response("<p>Use code A10 for 10%   off</p><p>Code B20 for 20% off - expired</p>");
    const r = await recheckSources([cand({}),
      cand({ code: "B20", evidence: { url: "https://blog.example/post", quote: "Code B20 for 20% off", fetched_at: "" } }),
      cand({ code: "C30", evidence: { url: "https://blog.example/post", quote: "Use code C30 today", fetched_at: "" } })], f);
    expect(r.kept.map(x => x.code)).toEqual(["A10"]);
    expect(r.dropped.map(x => [x.c.code, x.reason])).toEqual([["B20", "expired_near_code"], ["C30", "quote_not_on_page"]]);
  });

  it("matches a quote copied from text where two blocks ran together", async () => {
    const f: Fetcher = async () => new Response("<div>Use code</div><div>WELCOME10</div><div>for 10% off your first order</div>");
    const r = await recheckSources([cand({ code: "WELCOME10", evidence: { url: "https://blog.example/w", quote: "Use codeWELCOME10for 10% off", fetched_at: "" } })], f);
    expect(r.kept.map(x => x.code)).toEqual(["WELCOME10"]);
  });
});

describe("search agent", () => {
  it("allows the brand site, enabled hint sites and other pages, never disabled sites or affiliate links", () => {
    expect(allowedForTopup("https://shop.snorestop.com/pages/x", "snorestop.com")).toBe(true);
    expect(allowedForTopup("https://www.tenereteam.com/snorestop", "snorestop.com")).toBe(true);
    expect(allowedForTopup("https://www.simplycodes.com/store/snorestop", "snorestop.com")).toBe(false);
    expect(allowedForTopup("https://www.awin1.com/cread.php", "snorestop.com")).toBe(false);
    expect(allowedForTopup("https://blog.example/snorestop", "snorestop.com", "bounded")).toBe(true);
    expect(allowedForTopup("https://blog.example/snorestop", "snorestop.com", "long_prompt")).toBe(true);
    expect(allowedForTopup("https://www.worthepenny.com/coupon/snorestop", "snorestop.com", "long_prompt")).toBe(false);
  });

  it("searches, reads, reports and stops at the search limit", async () => {
    const steps: any[] = [
      [{ type: "tool-call", toolCallId: "1", toolName: "web_search", input: JSON.stringify({ q: "snorestop coupon" }) }],
      [{ type: "tool-call", toolCallId: "2", toolName: "read_page", input: JSON.stringify({ url: "https://www.simplycodes.com/x" }) },
       { type: "tool-call", toolCallId: "3", toolName: "read_page", input: JSON.stringify({ url: "https://snorestop.com/pages/offers" }) }],
      [{ type: "tool-call", toolCallId: "4", toolName: "report_offer", input: JSON.stringify({ kind: "code", code: "SLEEP20", discount_type: "percent",
        value: 20, min_order: null, ends: null, source_url: "https://snorestop.com/pages/offers", quote: "Take 20% off with code SLEEP20" }) }],
      [{ type: "text", text: "done" }],
    ];
    const tools: string[] = [];
    let i = 0;
    const model = new MockLanguageModelV2({ doGenerate: async (o: any) => {
      for (const m of o.prompt) for (const p of m.content ?? []) if (p.type === "tool-result") tools.push(`${p.toolName}:${JSON.stringify(p.output).slice(0, 40)}`);
      const content = steps[Math.min(i++, steps.length - 1)];
      return { content, finishReason: content[0].type === "text" ? "stop" : "tool-calls", usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 }, warnings: [] } as any;
    } });
    const calls: unknown[] = [];
    const gw = makeGateway({ model, sink: async x => { calls.push(x); } });
    const f: Fetcher = async url => url.endsWith("robots.txt") ? new Response("") : new Response("<p>Take 20% off with code SLEEP20</p>");
    const ctx = { runId: "r", domain: "snorestop.com", llmCalls: 0 };
    const r = await topup({ brand: "SnoreStop", domain: "snorestop.com" }, [], 1, gw, ctx, f,
      { search: async () => [{ title: "Offers", url: "https://snorestop.com/pages/offers", snippet: "" }] });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({ code: "SLEEP20", source: "topup", status: "hint_only" });
    expect(tools.some(t => t.startsWith("read_page") && t.includes("Not allowed"))).toBe(true);
    expect(ctx.llmCalls).toBe(1);
    expect(calls).toHaveLength(1);
  });
});
