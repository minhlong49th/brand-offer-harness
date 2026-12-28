import type { Fetcher } from "../src/pipeline/probe.js";
import { fakeShopify } from "./fake-shopify.js";

const HOME = `<html lang="en"><head><script src="https://cdn.shopify.com/x.js"></script>
<script>Shopify.currency = {"active":"USD","rate":"1.0"};</script></head><body><h1>Shop</h1></body></html>`;

/** Store Shopify giả cho verify: trang chủ, meta.json, vài collection và giỏ có code SAVE10 (10%). */
export function store(): Fetcher {
  const s = fakeShopify({ currencyAfterLocalize: "USD", codes: { SAVE10: { pct: 10 } } });
  return async (url, opts) => {
    const u = new URL(url);
    const html = (b: string) => new Response(`<html><body>${b}</body></html>`, { status: 200, headers: { "content-type": "text/html" } });
    switch (u.pathname) {
      case "/": return new Response(HOME, { status: 200, headers: { "content-type": "text/html" } });
      case "/meta.json": return Response.json({ myshopify_domain: "shop.myshopify.com", currency: "USD" });
      case "/collections/sale": return html("<p>Winter sale: 20% off everything</p>");
      case "/collections/ended": return html("<p>Black Friday 25% off has ended</p>");
      case "/collections/quiet": return html("<p>Our picks</p>");
      case "/collections/quiet/products.json":
        return Response.json({ products: [{ title: "A", variants: [{ price: "70.00", compare_at_price: "100.00", available: true }] }] });
      case "/collections/old": return new Response("gone", { status: 404 });
      default: return s.fetcher(url, opts);
    }
  };
}

