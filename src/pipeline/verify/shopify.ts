import { cfg } from "../../config.js";
import { BlockedError, json, MARKET_COUNTRY, MARKET_CURRENCY, type CodeCheck, type CodeToCheck, type VerifyCtx, type VerifyOutcome } from "./types.js";

interface Variant { id: number; price: number; available: boolean; title: string; productTitle: string }

async function variants(ctx: VerifyCtx): Promise<Variant[]> {
  const r = await json(await ctx.fetcher(`${ctx.base}/products.json?limit=250`, { jar: ctx.jar, accept: "application/json" }));
  const out: Variant[] = [];
  for (const p of r.products ?? []) for (const v of p.variants ?? []) {
    const price = Number(v.price);
    if (v.available && price > 0) out.push({ id: v.id, price, available: true, title: v.title ?? "", productTitle: p.title ?? "" });
  }
  return out.sort((a, b) => a.price - b.price);
}

const post = (ctx: VerifyCtx, path: string, body: unknown) =>
  ctx.fetcher(`${ctx.base}${path}`, { jar: ctx.jar, method: "POST", body: JSON.stringify(body), contentType: "application/json", accept: "application/json" });
const cart = async (ctx: VerifyCtx) => json(await ctx.fetcher(`${ctx.base}/cart.js`, { jar: ctx.jar, accept: "application/json" }));

/** Mức giảm của code: ưu tiên cấp giỏ, không có thì đọc từ từng dòng hàng (giảm gắn với sản phẩm). */
function discountOf(c: any, code: string): { valueType: CodeCheck["valueType"]; value: number | null } {
  const up = code.toUpperCase();
  const lvl = (c.cart_level_discount_applications ?? []).find((a: any) => String(a.title ?? a.code ?? "").toUpperCase() === up)
    ?? (c.cart_level_discount_applications ?? [])[0];
  if (lvl) return { valueType: lvl.value_type ?? null, value: lvl.value !== undefined ? Number(lvl.value) : null };
  for (const it of c.items ?? []) for (const a of it.line_level_discount_allocations ?? []) {
    const app = a.discount_application ?? {};
    if (String(app.title ?? "").toUpperCase() === up || !app.title) return { valueType: app.value_type ?? null, value: app.value !== undefined ? Number(app.value) : null };
  }
  return { valueType: null, value: null };
}

/**
 * Thử mọi code của một brand trong một giỏ (luật C5 chốt 26/12/2026): đặt quốc gia theo market, kiểm lại tiền tệ,
 * đo giảm giá có sẵn trước khi áp, áp lần lượt rồi gỡ code, luôn xóa giỏ. Không mở checkout, không nhập thông tin cá nhân.
 */
/**
 * Tên chuẩn của store: nhiều store chuyển a.com sang www.a.com. Cookie giỏ do a.com đặt không đi theo sang www,
 * nên nếu thêm hàng ở a.com rồi đọc giỏ ở www thì giỏ trống và code bị báo là không áp được. Dò một lần rồi dùng host cuối.
 */
async function canonicalBase(ctx: VerifyCtx): Promise<string> {
  const want = new URL(ctx.base);
  const strip = (h: string) => h.replace(/^www\./, "");
  let r: Response;
  try {
    r = await ctx.fetcher(`${ctx.base}/cart.js`, { jar: ctx.jar, accept: "application/json", maxRedirects: 0 });
  } catch { return ctx.base; }
  await r.body?.cancel().catch(() => undefined);
  if (r.status === 403 || r.status === 429) throw new BlockedError(`HTTP ${r.status}`);
  const loc = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
  if (!loc) return ctx.base;
  try {
    const u = new URL(loc, ctx.base);
    if (u.host !== want.host && strip(u.host) === strip(want.host)) return `https://${u.host}`;
  } catch { /* Location hỏng thì giữ host cũ */ }
  return ctx.base;
}

export async function verifyShopify(ctx0: VerifyCtx, codes: CodeToCheck[], cap?: number): Promise<VerifyOutcome> {
  const c = cfg();
  let ctx = ctx0;
  let checksNote: string | undefined;
  const checks: CodeCheck[] = [];
  const todo = codes.filter(x => x.code).slice(0, cap ?? c.verify.max_codes_per_brand);
  let added = false;
  let outcome: VerifyOutcome;
  try {
    ctx = { ...ctx0, base: await canonicalBase(ctx0) };
    if (ctx.base !== ctx0.base) checksNote = `cart host ${new URL(ctx.base).host}`;
    if (c.verify.localize && ctx.market) {
      const form = new URLSearchParams({ form_type: "localization", _method: "PUT", country_code: MARKET_COUNTRY[ctx.market] ?? "US", return_to: "/" });
      const r = await ctx.fetcher(`${ctx.base}/localization`, { jar: ctx.jar, method: "POST", body: form.toString(), contentType: "application/x-www-form-urlencoded" });
      if (r.status === 403 || r.status === 429) throw new BlockedError(`HTTP ${r.status}`);
      await r.body?.cancel().catch(() => undefined);
    }
    const vs = await variants(ctx);
    if (!vs.length) return { checks: todo.map(x => ({ code: x.code!, result: "unverifiable" as const, method: "shopify_cart" as const, reason: "no_product" })) };
    // Một giỏ cho cả brand: món rẻ nhất, hoặc món khớp product của code; số lượng đủ min_order lớn nhất, tối đa 10.
    const wantProduct = todo.find(x => x.product)?.product?.toLowerCase();
    const pick = (wantProduct && vs.find(v => v.productTitle.toLowerCase().includes(wantProduct))) || vs[0]!;
    const minOrder = Math.max(0, ...todo.map(x => x.min_order ?? 0));
    const qty = Math.min(10, Math.max(1, Math.ceil(minOrder / pick.price)));
    await json(await post(ctx, "/cart/add.js", { items: [{ id: pick.id, quantity: qty }] }));
    added = true;
    const base = await cart(ctx);
    const currency: string | null = base.currency ?? null;
    const mismatch = Boolean(ctx.market && currency && MARKET_CURRENCY[ctx.market] !== currency);
    const baseline = Number(base.total_discount ?? 0);
    for (const x of todo) {
      const code = x.code!;
      if (mismatch) { checks.push({ code, result: "unverifiable", method: "shopify_cart", reason: "market_mismatch", currency }); continue; }
      await json(await post(ctx, "/cart/update.js", { discount: code }));
      const after = await cart(ctx);
      const dc = (after.discount_codes ?? []).find((d: any) => String(d.code ?? "").toUpperCase() === code.toUpperCase());
      const gained = Number(after.total_discount ?? 0) - baseline;
      const d = discountOf(after, code);
      let check: CodeCheck;
      if (dc?.applicable && gained > 0) check = { code, result: "cart_ok", method: "shopify_cart", currency, totalBefore: base.total_price, totalAfter: after.total_price, ...d };
      else if (dc?.applicable) check = { code, result: "unverifiable", method: "shopify_cart", reason: "checkout_only", currency };
      else if (x.first_order_only) check = { code, result: "unverifiable", method: "shopify_cart", reason: "first_order_only", currency };
      else check = { code, result: "cart_failed", method: "shopify_cart", currency, totalBefore: base.total_price, totalAfter: after.total_price };
      checks.push(check);
      await json(await post(ctx, "/cart/update.js", { discount: "" }));   // gỡ code trước code kế tiếp
    }
    outcome = { checks, ...(checksNote ? { note: checksNote } : {}) };
  } catch (e) {
    const blocked = e instanceof BlockedError ? e.message : undefined;
    const done = new Set(checks.map(x => x.code));
    for (const x of todo) if (!done.has(x.code!)) checks.push({ code: x.code!, result: "unverifiable", method: "shopify_cart", reason: blocked ? "blocked" : "error", message: String(e) });
    outcome = { checks, blocked };
  }
  if (added) {
    try { await json(await post(ctx, "/cart/clear.js", {})); }
    catch { outcome.cartLeft = true; }      // ghi vào review; C8 xếp lịch xóa lại sau 10 phút, tối đa 3 lần
  }
  return outcome;
}
