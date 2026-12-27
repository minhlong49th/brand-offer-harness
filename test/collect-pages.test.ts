import * as cheerio from "cheerio";
import { CookieJar } from "tough-cookie";
import { describe, expect, it } from "vitest";
import { navCollections } from "../src/pipeline/brand-step.js";
import { collectPages, readable } from "../src/pipeline/collect-pages.js";
import type { Fetcher } from "../src/pipeline/probe.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

describe("readable", () => {
  it("keeps the announcement bar, the email sign-up popup and popup text inside <template>", () => {
    const html = `<html><body>
      <div class="announcement-bar"><p>Use code</p><p>SNORES15</p></div>
      <div id="newsletter-popup" style="display:none">Sign up and get 10% off with WELCOME10</div>
      <template id="drawer"><div>Free shipping over $35 with code SHIPFREE</div></template>
      <template id="icons"><svg></svg></template>
      <main>Shop pillows</main></body></html>`;
    const t = readable(html);
    expect(t).toMatch(/Use code SNORES15/);
    expect(t).toContain("WELCOME10");
    expect(t).toContain("SHIPFREE");
    expect(t).toContain("Shop pillows");
  });
});

describe("collectPages", () => {
  it("reads FAQ, promotion and coupon links, then guessed Shopify pages, and skips pages that are missing", async () => {
    const home = "https://shop.test/";
    const html = `<html><body><header><a href="/pages/faq">FAQ</a><a href="/collections/all">All</a></header>
      <div class="announcement-bar"><a href="/pages/student-discount?ref=x">Student discount</a></div>
      <footer><a href="https://other.test/coupon">Partner coupon</a></footer><main>Home</main></body></html>`;
    const asked: string[] = [];
    const fetcher: Fetcher = async url => {
      asked.push(new URL(url).pathname);
      if (url.endsWith("/pages/faq")) return new Response("<body><p>Get 10% off your first order with code HELLO10</p></body>");
      if (url.endsWith("/pages/student-discount")) return new Response("<body>Students save 15%</body>");
      return new Response("nf", { status: 404 });
    };
    const pages = await collectPages({ home, platform: "shopify", $: cheerio.load(html), html }, new CookieJar(), fetcher);
    expect(asked).toEqual(expect.arrayContaining(["/pages/faq", "/pages/student-discount", "/pages/promotions", "/pages/offers"]));
    expect(asked).not.toContain("/collections/all");
    expect(asked.some(p => p.includes("coupon"))).toBe(false);
    expect(asked.filter(p => p === "/pages/faq")).toHaveLength(1);
    expect(pages.map(p => p.url)).toEqual([home, "https://shop.test/pages/faq", "https://shop.test/pages/student-discount"]);
    expect(pages[1]!.text).toContain("HELLO10");
  });
});

describe("navCollections", () => {
  it("lists collection handles from menu links once, in order", () => {
    expect(navCollections('/collections/brackets /collections/mini-storage?page=2 https://shop.com/collections/brackets /products/x /collections/all'))
      .toEqual(["brackets", "mini-storage", "all"]);
  });
});
