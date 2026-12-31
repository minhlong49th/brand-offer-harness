import { describe, expect, it } from "vitest";
import { CookieJar } from "tough-cookie";
import { memoryStore } from "../src/db/store.js";
import type { Gateway } from "../src/llm/gateway.js";
import { guessHomeBrand } from "../src/pipeline/blocked-brand.js";
import { brandStep, unreadable } from "../src/pipeline/brand-step.js";
import { decideBrandType, decideMarketWithDomain, foreignCcTld, guessMarket } from "../src/pipeline/decide.js";
import { probe, type Fetcher } from "../src/pipeline/probe.js";
import { research } from "../src/pipeline/research.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

// Các ca lấy từ số liệu Long chạy trên VPS ngày 31/12/2026 cho 22 brand lỗi của lô 7 và lô 8.

const html = (body: string, head = "", lang = "en") => `<!doctype html><html lang="${lang}"><head>${head}</head><body>${body}</body></html>`;
const route = (map: Record<string, () => Response>): { fetcher: Fetcher; calls: string[] } => {
  const calls: string[] = [];
  const fetcher: Fetcher = async url => { calls.push(url); return (map[url] ?? (() => new Response("nf", { status: 404 })))(); };
  return { fetcher, calls };
};
const page = (s: string, status = 200) => () => new Response(s, { status, headers: { "content-type": "text/html" } });
const filler = (n: number) => Array.from({ length: n }, (_, i) => `Paragraph ${i} about our team and story.`).join(" ");

describe("market rules (C)", () => {
  it("maps .eu and euro country domains to EU only when no currency is read", () => {
    expect(decideMarketWithDomain(null, { lang: "nl", domain: "erotouch.eu" })).toMatchObject({ market: "EU" });
    expect(decideMarketWithDomain(null, { lang: "fr", domain: "boutique.fr" })).toMatchObject({ market: "EU" });
    expect(decideMarketWithDomain("USD", { lang: "en", domain: "brand.eu" })).toMatchObject({ market: "US" });
  });
  it("keeps the $ rule when the only other sign is a +1 phone (krakenkratom)", () => {
    const g = guessMarket({ lang: "en", domain: "krakenkratom.com", text: "Kratom capsules $19.99, powder $29.99. Call +1 555 123 4567" });
    expect(g?.market).toBe("US");
    expect(g?.reason).toMatch(/phone \+1/);
  });
  it("uses the $ rule on .io, .app and .school sites too", () => {
    expect(guessMarket({ lang: "en", domain: "printago.io", text: "Plans from $9" })?.market).toBe("US");
    expect(guessMarket({ lang: "en", domain: "motiondesign.school", text: "Course $299" })?.market).toBe("US");
  });
  it("reads prices written as US$ (forevervacation)", () => {
    const text = "Tours from US$1,200. Lisbon US$990, Rome US$1,450, Paris US$1,100. Also C$1,600.";
    expect(guessMarket({ lang: "en", domain: "forevervacation.com", text })?.market).toBe("US");
  });
  it("reads a non-English site priced in euros as EU, or DE in German", () => {
    const eur = "Vibrator €39,95 Massageolie €12,50 Lingerie €24,99 Gratis verzending";
    expect(guessMarket({ lang: "nl", domain: "erotouch.eu", text: eur })?.market).toBe("EU");
    expect(guessMarket({ lang: "de", domain: "laden.com", text: eur })?.market).toBe("DE");
    expect(guessMarket({ lang: "en", domain: "shop.com", text: eur })).toBeNull();
  });
  it("tells which country domains are outside the coupon-aggregator markets", () => {
    expect(foreignCcTld("tongkatbutiken.se")).toBe(true);
    expect(foreignCcTld("shop.com.pk")).toBe(true);
    for (const d of ["editgpt.app", "printago.io", "brand.ai", "erotouch.eu", "a.co.uk", "a.com", "a.de"]) expect(foreignCcTld(d)).toBe(false);
  });
});

describe("brand_type rules (B)", () => {
  it("calls a site with SoftwareApplication JSON-LD saas (akiflow, editgpt, promptmetheus)", () => {
    expect(decideBrandType({ platform: "other", jsonld: [{ "@type": "SoftwareApplication" }], navHrefs: "/pricing", text: "Plan your day" })).toBe("saas");
    expect(decideBrandType({ platform: "woocommerce", jsonld: [{ "@type": ["Organization", "SoftwareApplication"] }], navHrefs: "", text: "x" })).toBe("saas");
  });
  it("calls WooCommerce without products but with a pricing page saas (hypersku, mobilemonkey)", () => {
    const p = { platform: "woocommerce" as const, jsonld: [], navHrefs: "/pricing/ /login", text: "Start free trial, billed annually" };
    expect(decideBrandType({ ...p, productCount: 0 })).toBe("saas");
    expect(decideBrandType({ ...p, productCount: null })).toBe("saas");
    expect(decideBrandType({ ...p, productCount: 12 })).toBeNull();
    expect(decideBrandType({ ...p, navHrefs: "/shop", text: "Add to cart", productCount: null })).toBe("dtc");
  });
  it("finds a #pricing link anywhere on the page", () => {
    expect(decideBrandType({ platform: "other", jsonld: [], navHrefs: "/about", text: "Start free trial",
      html: '<a href="/#pricing">Pricing</a>' })).toBe("saas");
  });
  it("calls a site full of prices without a pricing page dtc (erotouch)", () => {
    const text = Array.from({ length: 12 }, (_, i) => `Item ${i} €${10 + i},95`).join(" ");
    expect(decideBrandType({ platform: "other", jsonld: [], navHrefs: "/nl/cadeaus", text })).toBe("dtc");
    expect(decideBrandType({ platform: "other", jsonld: [], navHrefs: "/nl", text: "Item €10" })).toBeNull();
  });
});

describe("probe", () => {
  it("does not call a WordPress site without WooCommerce a store (adalysis, kalixhealth)", async () => {
    const { fetcher } = route({ "https://adalysis.com/": page(html('<link href="/wp-content/themes/x.css"><a href="/pricing">Pricing</a> Start free trial')) });
    const p = await probe("adalysis.com", new CookieJar(), fetcher);
    expect(p.platform).toBe("other");
    expect(decideBrandType(p)).toBe("saas");
  });
  it("still calls a WordPress site with WooCommerce markers woocommerce", async () => {
    const { fetcher } = route({ "https://shop.com/": page(html('<body class="woocommerce"><link href="/wp-content/a.css">Shop')) });
    expect((await probe("shop.com", new CookieJar(), fetcher)).platform).toBe("woocommerce");
  });
  it("reads the currency from og:price:currency", async () => {
    const { fetcher } = route({ "https://store.com/": page(html("Shop", '<meta property="og:price:currency" content="usd">')) });
    expect((await probe("store.com", new CookieJar(), fetcher)).currency).toBe("USD");
  });
});

const SHOPIFY_HOME = html(`<header><a href="/collections/all">Shop</a></header>${filler(30)}`,
  '<script>Shopify.shop = "feiyu.myshopify.com"; Shopify.currency = {"active":"USD","rate":"1.0"};</script><script src="https://cdn.shopify.com/x.js"></script>');

describe("store on a subdomain (A)", () => {
  it("reads store.feiyu-tech.com, not the company site, and keeps the root domain as the brand", async () => {
    const { fetcher, calls } = route({
      "https://feiyu-tech.com/": page(html(filler(20))),
      "https://store.feiyu-tech.com/": page(SHOPIFY_HOME),
      "https://store.feiyu-tech.com/meta.json": () => Response.json({ name: "FeiyuTech", currency: "USD", myshopify_domain: "feiyu.myshopify.com" }),
      "https://store.feiyu-tech.com/products.json?limit=250": () => Response.json({ products: [{ id: 1 }] }),
    });
    const r = await brandStep("https://store.feiyu-tech.com/?ref=abc", fetcher);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draft).toMatchObject({ domain: "feiyu-tech.com", host: "store.feiyu-tech.com", platform: "shopify", market: "US", brand_type: "dtc" });
    expect(r.draft.notes).toContain("host_subdomain: store.feiyu-tech.com");
    expect(calls).not.toContain("https://feiyu-tech.com/");
  });
  it("falls back to the root domain when the subdomain is an app shell (app.mobilemonkey.com)", async () => {
    const shell = `<html><head>${"<script>var a=1;</script>".repeat(300)}</head><body><div id="root"></div></body></html>`;
    const { fetcher } = route({
      "https://app.mobilemonkey.com/": page(shell),
      "https://mobilemonkey.com/": page(html(`<a href="/pricing">Pricing</a> Start free trial. ${filler(20)}`, "", "en-us")),
    });
    const r = await brandStep("https://app.mobilemonkey.com/signup", fetcher);
    if (!r.ok) throw new Error("not ok");
    expect(r.draft).toMatchObject({ domain: "mobilemonkey.com", host: "mobilemonkey.com", brand_type: "saas", market: "US" });
  });
  it("falls back to the root domain when the subdomain is blocked", async () => {
    const { fetcher } = route({
      "https://shop.brand.com/": page("denied", 403),
      "https://brand.com/": page(SHOPIFY_HOME),
      "https://brand.com/meta.json": () => Response.json({ name: "Brand", currency: "GBP" }),
    });
    const r = await brandStep("https://shop.brand.com/", fetcher);
    if (!r.ok) throw new Error("not ok");
    expect(r.draft).toMatchObject({ host: "brand.com", market: "UK" });
  });
});

describe("SaaS default market and unreadable pages", () => {
  it("guesses US for an English SaaS site that shows no country (innago)", async () => {
    const { fetcher } = route({ "https://innago.com/": page(html(`<nav><a href="/pricing">Pricing</a></nav> Free property management software. Sign up free. ${filler(20)}`)) });
    const r = await brandStep("https://innago.com/", fetcher);
    if (!r.ok) throw new Error("not ok");
    expect(r.draft).toMatchObject({ brand_type: "saas", market: "US" });
    expect(r.draft.notes.some(n => n.startsWith("market_guessed: US (SaaS"))).toBe(true);
  });
  it("treats a 3xx with no page and a JS shell as unreadable (flashrouters, goldfishdistro)", () => {
    expect(unreadable({ status: 307, platform: "other", jsonld: [], text: "Redirecting", html: "<html>Redirecting</html>" })).toBe(true);
    expect(unreadable({ status: 200, platform: "other", jsonld: [], text: "Loading", html: "x".repeat(6000) })).toBe(true);
    expect(unreadable({ status: 200, platform: "other", jsonld: [], text: "Small real page", html: "<p>Small real page</p>" })).toBe(false);
    expect(unreadable({ status: 200, platform: "shopify", jsonld: [], text: "Loading", html: "x".repeat(6000) })).toBe(false);
  });
});

/** Gateway giả theo bước: home_brand trả guess, các bước khác trả rỗng. */
const gw = (guess: unknown, seen: string[] = []): Gateway => ({
  async callJson(_ctx, step) {
    seen.push(step);
    if (step === "home_brand") return guess as never;
    if (step.startsWith("extract_offers")) return { offers: [] } as never;
    if (step.startsWith("about")) return { about: null } as never;
    if (step === "categories") return { categories: [] } as never;
    return {} as never;
  },
  async runAgent() { return { steps: 0 }; },
});

describe("homepage model when the rules cannot decide (D)", () => {
  const HYP = html(`Hypnosis downloads to sleep better and stop smoking. ${filler(20)}`);
  it("fills market and brand_type from one model call, marked as guessed", async () => {
    const seen: string[] = [];
    const { fetcher } = route({ "https://hypnoticworld.com/": page(HYP) });
    const r = await research("https://www.hypnoticworld.com/affiliates/", { fetcher, store: memoryStore(),
      gateway: gw({ name: "Hypnotic World", brand_type: "saas", market: null, reason: "sells hypnosis audio downloads" }, seen) });
    expect(r.draft).toMatchObject({ brand_type: "saas", market: "US" });
    expect(r.review).toContain("brand_type_guessed: saas (homepage model: sells hypnosis audio downloads)");
    expect(r.review).toContain("market_guessed: US (homepage model: SaaS, English site, no country shown)");
    expect(r.review).not.toContain("market_unknown");
    expect(seen.filter(s => s === "home_brand")).toHaveLength(1);
  });
  it("does not call the model when the rules already decided", async () => {
    const seen: string[] = [];
    const { fetcher } = route({ "https://innago.com/": page(html(`<nav><a href="/pricing">Pricing</a></nav> Sign up free. ${filler(20)}`)) });
    await research("https://innago.com/", { fetcher, store: memoryStore(), gateway: gw({}, seen) });
    expect(seen).not.toContain("home_brand");
  });
  it("ignores a model market for a site on a foreign country domain (tongkatbutiken.se)", async () => {
    const g = await guessHomeBrand("tongkatbutiken.se", "sv", "Köp tongkat ali 299 kr", gw({ name: null, brand_type: "dtc", market: "EU", reason: "Swedish shop" }),
      { runId: "t", domain: "tongkatbutiken.se", llmCalls: 0 });
    expect(g).toMatchObject({ brandType: "dtc", market: null });
  });
});

describe("follow-ups from the re-run of 22 brands (31/12/2026)", () => {
  it("does not count the host_subdomain note as a domain error in the report", async () => {
    const { stepOf } = await import("../src/export/run-report.js");
    expect(stepOf("host_subdomain: store.feiyu-tech.com")).toBeNull();
    expect(stepOf("needs_domain (impact): impact short link hides the destination")).toBe("domain");
  });
  it("falls back to the root domain when the subdomain is a small app page (app.mobilemonkey.com)", async () => {
    const { fetcher } = route({
      "https://app.mobilemonkey.com/": page('<html><head><script src="/app.js"></script></head><body><div id="root">Loading app</div></body></html>'),
      "https://mobilemonkey.com/": page(html(`<a href="/pricing">Pricing</a> Start free trial. ${filler(20)}`, "", "en-us")),
    });
    const r = await brandStep("https://app.mobilemonkey.com/signup?a_aid=x", fetcher);
    if (!r.ok) throw new Error("not ok");
    expect(r.draft).toMatchObject({ host: "mobilemonkey.com", brand_type: "saas", market: "US" });
    expect(r.draft.notes.some(n => n.startsWith("host_subdomain"))).toBe(false);
  });
  it("picks the category again when the stored one belongs to the other brand_type (indiegala)", async () => {
    const store = memoryStore();
    await store.saveBrand({ domain: "toolbox.example", brand: "Toolbox", affiliateLink: "https://toolbox.example/", platform: "other", currency: null,
      market: null, brandType: "dtc", logo: null, about: "Toolbox makes tools.", categories: ["Entertainment"], evidence: {}, notes: [] });
    const seen: string[] = [];
    const { fetcher } = route({ "https://toolbox.example/": page(html(`Plan your projects. ${filler(20)}`,
      '<script type="application/ld+json">{"@type":"SoftwareApplication","name":"Toolbox"}</script>')) });
    const r = await research("https://toolbox.example/", { fetcher, store, gateway: gw({}, seen) });
    expect(r.draft?.brand_type).toBe("saas");
    expect(r.review).toContain("categories_reset: Entertainment is not a saas category");
    expect(r.draft?.categories).not.toContain("Entertainment");
    expect(seen).toContain("categories");
  });
  it("tells the model that travel, games and entertainment are dtc", async () => {
    const { loadPrompt } = await import("../src/llm/prompts.js");
    for (const name of ["home-brand", "blocked-brand"]) expect(loadPrompt(name, { domain: "x.com", lang: "en" })).toMatch(/travel and tours.*games and entertainment/);
  });
});
