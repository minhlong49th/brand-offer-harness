import type { Fetcher } from "../src/pipeline/probe.js";

export interface FakeShop {
  currencyAfterLocalize?: string;             // tiền tệ giỏ sau khi đặt quốc gia
  autoDiscount?: number;                      // giảm tự động của store (đơn vị nhỏ nhất)
  codes: Record<string, { pct?: number; lineLevel?: boolean; minQty?: number }>;
  rateLimitAfter?: number;                    // trả 429 sau N request
}

/** Store Shopify giả, giữ trạng thái giỏ, ghi lại mọi request. */
export function fakeShopify(o: FakeShop) {
  const calls: string[] = [];
  let currency = "VND", qty = 0, code = "", n = 0;
  const price = 500;
  const state = () => {
    const subtotal = price * qty;
    const c = o.codes[code.toUpperCase()];
    const ok = Boolean(c && qty >= (c.minQty ?? 1));
    const codeDisc = ok && c?.pct ? Math.round(subtotal * c.pct / 100) : 0;
    const total_discount = (o.autoDiscount ?? 0) + codeDisc;
    return {
      currency, total_price: subtotal - total_discount, total_discount,
      discount_codes: code ? [{ code, applicable: ok }] : [],
      cart_level_discount_applications: ok && !c?.lineLevel ? [{ title: code, value_type: "percentage", value: String(c?.pct) }] : [],
      items: qty ? [{ id: 1, quantity: qty, line_level_discount_allocations: ok && c?.lineLevel
        ? [{ amount: codeDisc, discount_application: { title: code, value_type: "percentage", value: String(c?.pct) } }] : [] }] : [],
    };
  };
  const fetcher: Fetcher = async (url, opts) => {
    const u = new URL(url);
    calls.push(`${opts?.method ?? "GET"} ${u.pathname}${opts?.body && u.pathname === "/cart/update.js" ? " " + opts.body : ""}`);
    if (o.rateLimitAfter !== undefined && ++n > o.rateLimitAfter) return new Response("slow down", { status: 429 });
    switch (u.pathname) {
      case "/localization": currency = o.currencyAfterLocalize ?? "USD"; return new Response("", { status: 200 });
      case "/products.json": return Response.json({ products: [{ title: "Pillow", variants: [{ id: 1, price: "5.00", available: true, title: "Default" }] }] });
      case "/cart/add.js": qty += JSON.parse(String(opts?.body)).items[0].quantity; return Response.json({});
      case "/cart.js": return Response.json(state());
      case "/cart/update.js": code = JSON.parse(String(opts?.body)).discount ?? ""; return Response.json(state());
      case "/cart/clear.js": qty = 0; code = ""; return Response.json(state());
      default: return new Response("nf", { status: 404 });
    }
  };
  return { fetcher, calls, cartQty: () => qty };
}
