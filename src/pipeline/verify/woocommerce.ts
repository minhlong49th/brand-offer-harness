import { cfg } from "../../config.js";
import { BlockedError, json, type CodeCheck, type CodeToCheck, type VerifyCtx, type VerifyOutcome } from "./types.js";

const decode = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#8220;|&#8221;/g, '"').trim();

/** WooCommerce Store API: Nonce và Cart-Token lấy từ header lần gọi đầu; mọi code thử trong một giỏ, gỡ code giữa các lần. */
export async function verifyWoo(ctx: VerifyCtx, codes: CodeToCheck[], cap?: number): Promise<VerifyOutcome> {
  const api = `${ctx.base}/wp-json/wc/store/v1`;
  const todo = codes.filter(x => x.code).slice(0, cap ?? cfg().verify.max_codes_per_brand);
  const checks: CodeCheck[] = [];
  let headers: Record<string, string> = {};
  const call = (path: string, body?: unknown, method: "GET" | "POST" = body === undefined ? "GET" : "POST") =>
    ctx.fetcher(`${api}${path}`, { jar: ctx.jar, method, body: body === undefined ? undefined : JSON.stringify(body),
      contentType: "application/json", accept: "application/json", headers });
  let added = false;
  let disabled = false;
  let outcome: VerifyOutcome;
  try {
    const first = await call("/cart");
    if (first.status === 403 || first.status === 429) throw new BlockedError(`HTTP ${first.status}`);
    headers = { Nonce: first.headers.get("nonce") ?? "", "Cart-Token": first.headers.get("cart-token") ?? "" };
    const base = await json(first);
    const products = await json(await call("/products?per_page=20&orderby=price&order=asc&stock_status=instock"));
    const p = (products as any[]).find(x => x.is_purchasable && x.type === "simple");
    if (!p) return { checks: todo.map(x => ({ code: x.code!, result: "unverifiable" as const, method: "woo_store_api" as const, reason: "no_product" })) };
    const price = Number(p.prices?.price ?? 0) / 10 ** Number(p.prices?.currency_minor_unit ?? 2);
    const minOrder = Math.max(0, ...todo.map(x => x.min_order ?? 0));
    const qty = Math.min(10, Math.max(1, price > 0 ? Math.ceil(minOrder / price) : 1));
    await json(await call("/cart/add-item", { id: p.id, quantity: qty }));
    added = true;
    const baseline = Number(base?.totals?.total_discount ?? 0);
    for (const x of todo) {
      const code = x.code!;
      const res = await call("/cart/apply-coupon", { code });
      if (res.status === 403 || res.status === 429) throw new BlockedError(`HTTP ${res.status}`);
      const body = await json(res);
      if (!res.ok) {
        // Không return ở đây: giỏ đã có hàng, nên vẫn phải chạy bước dọn giỏ ở dưới.
        if (body.code === "woocommerce_rest_cart_coupon_disabled") { disabled = true; break; }
        const msg = decode(String(body.message ?? ""));
        checks.push(body.code === "woocommerce_rest_cart_coupon_error"
          ? (x.first_order_only ? { code, result: "unverifiable", method: "woo_store_api", reason: "first_order_only", message: msg }
            : { code, result: "cart_failed", method: "woo_store_api", message: msg })
          : { code, result: "unverifiable", method: "woo_store_api", reason: "error", message: msg });
        continue;
      }
      const gained = Number(body.totals?.total_discount ?? 0) - baseline;
      checks.push(gained > 0
        ? { code, result: "cart_ok", method: "woo_store_api", currency: body.totals?.currency_code ?? null }
        : { code, result: "unverifiable", method: "woo_store_api", reason: "checkout_only" });
      await call("/cart/remove-coupon", { code });
    }
    outcome = disabled
      ? { checks: todo.map(y => ({ code: y.code!, result: "coupons_disabled" as const, method: "woo_store_api" as const })), brandStatus: "coupons_disabled" }
      : { checks };
  } catch (e) {
    const blocked = e instanceof BlockedError ? e.message : undefined;
    const done = new Set(checks.map(x => x.code));
    for (const x of todo) if (!done.has(x.code!)) checks.push({ code: x.code!, result: "unverifiable", method: "woo_store_api", reason: blocked ? "blocked" : "error", message: String(e) });
    outcome = { checks, blocked };
  }
  if (added) {
    try {
      const items = (await json(await call("/cart"))).items ?? [];
      for (const it of items) await call("/cart/remove-item", { key: it.key });
    } catch { outcome.cartLeft = true; }
  }
  return outcome;
}
