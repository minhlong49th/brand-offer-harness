import { MockLanguageModelV2 } from "ai/test";
import { describe, expect, it } from "vitest";
import { makeGateway } from "../src/llm/gateway.js";
import { _resetRobots } from "../src/net/robots.js";
import { _resetHintSpacing } from "../src/pipeline/hints/index.js";
import type { Fetcher } from "../src/pipeline/probe.js";
import { runBrand } from "../src/pipeline/run-brand.js";
import { readFileSync } from "node:fs";

process.env.HARNESS_CONFIG = "config/harness.yaml";
const HOME = `<html lang="en"><head><title>SnoreStop</title><meta property="og:site_name" content="SnoreStop">
  <script>Shopify.shop="snorestop.myshopify.com"</script></head><body>
  <div class="announcement-bar">Use code SNORES10 for 10% off sitewide.</div></body></html>`;
const ABOUT = "SnoreStop makes natural, chewable tablets and sprays that help adults reduce snoring and sleep more quietly at night. "
  + "The formulas use homeopathic ingredients and are sold online across the United States for people and partners who want a calmer night. "
  + "The company has focused on simple, non-invasive snoring relief since it started.";
const text = (o: unknown) => [{ type: "text", text: JSON.stringify(o) }];
const call = (id: string, toolName: string, input: unknown) => ({ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) });

describe("runBrand with C6", () => {
  it("adds hint and search-agent offers only when the brand is short, keeps them unverified, drops a fake quote", async () => {
    _resetRobots(); _resetHintSpacing();
    const script: any[] = [
      text({ about: ABOUT }), text({ categories: ["Health & Wellness"] }),
      text({ offers: [{ kind: "code", code: "SNORES10", discount_type: "percent", value: 10, min_order: null, product: null, first_order_only: false, ends: null, quote: "Use code SNORES10 for 10% off sitewide" }] }),
      text({ offers: [{ kind: "code", code: "SNORES10", discount_type: "percent", value: 10, min_order: null, product: null, first_order_only: false, ends: null, quote: "Use code SNORES10 for 10% off sitewide" }] }),
      [call("1", "web_search", { q: "snorestop promo code" })],
      [call("2", "report_offer", { kind: "code", code: "BLOG25", discount_type: "percent", value: 25, min_order: null, ends: null, source_url: "https://sleepblog.example/snorestop", quote: "Readers get 25% off with BLOG25" }),
       call("3", "report_offer", { kind: "code", code: "MADEUP50", discount_type: "percent", value: 50, min_order: null, ends: null, source_url: "https://sleepblog.example/snorestop", quote: "Take 50% off with MADEUP50" })],
      [{ type: "text", text: "done" }],
    ];
    let i = 0;
    const model = new MockLanguageModelV2({ doGenerate: async () => {
      const content = script[Math.min(i++, script.length - 1)];
      return { content, finishReason: content[0].type === "tool-call" ? "tool-calls" : "stop", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 }, warnings: [] } as any;
    } });
    const urls: string[] = [];
    const fetcher: Fetcher = async url => {
      urls.push(url);
      const u = new URL(url);
      if (u.pathname === "/robots.txt") return new Response("");
      if (u.host === "snorestop.com" && u.pathname === "/") return new Response(HOME);
      if (u.pathname === "/meta.json") return Response.json({ myshopify_domain: "snorestop.myshopify.com", currency: "USD", name: "SnoreStop" });
      if (u.host.includes("tenereteam")) return new Response(readFileSync("test/fixtures/hints/sample.html", "utf8"));
      if (u.host === "sleepblog.example") return new Response("<p>Readers get 25% off with BLOG25</p>");
      return new Response("nf", { status: 404 });
    };
    const search = async (q: string) => q.startsWith("site:www.tenereteam.com") || q.startsWith("site:tenereteam.com")
      ? [{ title: "SnoreStop Coupons", url: "https://www.tenereteam.com/snorestop-coupons", snippet: "" }]
      : q.startsWith("site:") ? [] : [{ title: "SnoreStop deal", url: "https://sleepblog.example/snorestop", snippet: "" }];
    const r = await runBrand("https://snorestop.com/?sca_ref=1", { fetcher, search, gateway: makeGateway({ model, sink: async () => {} }) });
    const all = [...r.published, ...r.held];
    expect(r.published.map(o => o.code)).toEqual(["SNORES10"]);
    expect(all.filter(o => o.source === "tenereteam").map(o => o.code).filter(Boolean)).toEqual(["SNORE15", "TEN60"]);
    expect(all.filter(o => o.source === "topup").map(o => o.code)).toEqual(["BLOG25"]);
    expect(r.review).toContain("topup dropped MADEUP50: quote_not_on_page");
    expect(urls.some(u => /simplycodes|worthepenny|sca_ref/.test(u))).toBe(false);
  }, 30000);
});
