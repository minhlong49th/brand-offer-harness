import { describe, expect, it } from "vitest";
import { brandStep } from "../src/pipeline/brand-step.js";
import type { Fetcher } from "../src/pipeline/probe.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

const HOME = `<!doctype html><html lang="en"><head>
<title>Snore Stop | Natural snoring relief</title>
<meta property="og:site_name" content="SnoreStop">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<link rel="icon" href="/favicon.ico">
<meta property="og:image" content="https://cdn.shopify.com/s/files/og.jpg">
<script>Shopify.shop = "snorestop.myshopify.com"; Shopify.currency = {"active":"VND","rate":"25840.0"};</script>
<script src="https://cdn.shopify.com/s/x.js"></script>
</head><body>
<div class="announcement-bar">Use code SNORES10 for 10% off</div>
<header><nav><a href="/collections/all">Shop</a><a href="/pages/shipping-info">Shipping</a><a href="https://other.com/sale">Partner sale</a></nav></header>
<main>Stop snoring tonight.</main></body></html>`;

const routes: Record<string, () => Response> = {
  "https://snorestop.com/": () => new Response(HOME, { headers: { "content-type": "text/html" } }),
  "https://snorestop.com/meta.json": () => Response.json({ name: "SnoreStop", myshopify_domain: "snorestop.myshopify.com", currency: "USD" }),
  "https://snorestop.com/products.json?limit=250": () => Response.json({ products: [{ id: 1 }, { id: 2 }] }),
  "https://snorestop.com/collections/sale": () => new Response("<html><body>Sale: 20% off pillows</body></html>"),
  "https://snorestop.com/pages/shipping-info": () => new Response("<html><body>Free shipping over $50</body></html>"),
  "https://snorestop.com/apple-touch-icon.png": () => new Response(null, { headers: { "content-type": "image/png", "content-length": "9000" } }),
  "https://cdn.shopify.com/s/files/og.jpg": () => new Response(null, { headers: { "content-type": "image/jpeg" } }),
};

const calls: string[] = [];
const fake: Fetcher = async url => { calls.push(url); return (routes[url] ?? (() => new Response("nf", { status: 404 })))(); };

describe("brandStep on a Shopify store", () => {
  it("finds domain, platform, base currency, market, brand_type, name, logo and offer pages", async () => {
    const r = await brandStep("https://snorestop.com/collections/all?sca_ref=11610261.TWHUW22BJX", fake);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const d = r.draft;
    expect(d).toMatchObject({ domain: "snorestop.com", platform: "shopify", currency: "USD", presentment_currency: "VND",
      market: "US", brand_type: "dtc", brand: "SnoreStop" });
    // apple-touch-icon is 180 px, below 256, so it is kept only as a fallback; og:image wins
    expect(d.logo).toBe("https://cdn.shopify.com/s/files/og.jpg");
    expect(d.pages.map(p => p.kind)).toEqual(["home", "sale", "shipping"]);
    expect(d.pages[0]!.text.startsWith("Use code SNORES10")).toBe(true);
    expect(calls.some(c => c.includes("sca_ref"))).toBe(false);
    expect(calls.some(c => c.includes("other.com"))).toBe(false);
  });

  it("sends an Impact short link to review without any request", async () => {
    const before = calls.length;
    const r = await brandStep("https://brand.sjv.io/c/1/2/3", fake);
    expect(r).toMatchObject({ ok: false });
    expect(calls.length).toBe(before);
  });
});
