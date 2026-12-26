import { assertSafeClick, assertSafeField, detectBlockIn, isCheckoutUrl, UnsafeActionError,
  type BrowserDriver, type BrowserPage, type FieldAttrs } from "../src/browser/driver.js";

export interface FakeSite {
  home?: string;                                   // html trang chủ
  couponOnCheckout?: boolean;                      // trang giỏ không có ô code
  revealLink?: boolean;                            // ô code ẩn sau link "Have a coupon?"
  codes: Record<string, number>;                   // code -> số tiền giảm
  removeCode?: boolean;                            // có nút gỡ code
  couponField?: FieldAttrs;                        // thuộc tính ô code
}

/** Một site WooCommerce/BigCommerce giả cho test kịch bản trình duyệt, có cùng luật an toàn với driver thật. */
export function fakeDriver(site: FakeSite) {
  const log: string[] = [];
  let qty = 0, applied: string | null = null, notice = "", revealed = !site.revealLink, url = "";
  const price = 40;
  const total = () => qty * price - (applied ? site.codes[applied]! : 0);
  const cartText = () => [qty ? "Pillow × 1" : "Your cart is empty", notice, `Subtotal`, `$${(qty * price).toFixed(2)}`,
    applied ? `Coupon: ${applied}` : "", "Total", `$${total().toFixed(2)}`].filter(Boolean).join("\n");
  const exists = (s: string): boolean => {
    const path = new URL(url).pathname;
    if (path.startsWith("/product/")) return s === "button.single_add_to_cart_button";
    if (/^\/cart(\/|\.php)?$/.test(path)) {
      if (s === "input[name*='coupon' i]") return !site.couponOnCheckout && revealed;
      if (s === "a:has-text('coupon')") return Boolean(site.revealLink) && !revealed;
      if (s === "button[name='apply_coupon']") return !site.couponOnCheckout && revealed;
      if (s === "a.woocommerce-remove-coupon") return Boolean(applied && site.removeCode);
      if (s === "a.remove") return qty > 0;
    }
    return false;
  };
  const page: BrowserPage = {
    async goto(u) {
      if (isCheckoutUrl(u)) throw new UnsafeActionError("refused to open checkout");
      url = u; log.push(`goto ${new URL(u).pathname}`); notice = "";
      return { status: 200 };
    },
    url: () => url,
    async html() {
      const p = new URL(url).pathname;
      return p === "/" ? (site.home ?? `<a href="/product/pillow/">Pillow</a><a href="/checkout/">Checkout</a>`) : `<main>${cartText()}</main>`;
    },
    async text() { return cartText(); },
    async click(s) {
      const label = s === "button.single_add_to_cart_button" ? "Add to cart" : s === "a.remove" ? "×" : s;
      assertSafeClick(label);
      log.push(`click ${s}`);
      if (s === "button.single_add_to_cart_button") qty = 1;
      if (s === "a:has-text('coupon')") revealed = true;
      if (s === "a.remove") qty = 0;
      if (s === "a.woocommerce-remove-coupon") { applied = null; notice = "Coupon has been removed."; }
      if (s === "button[name='apply_coupon']") {
        const code = typed.toUpperCase();
        if (site.codes[code] !== undefined) { applied = code; notice = "Coupon code applied successfully."; }
        else notice = `Coupon "${typed.toLowerCase()}" does not exist!`;
      }
    },
    async fill(s, v) { assertSafeField(site.couponField ?? { name: "coupon_code", placeholder: "Coupon code" }); typed = v; log.push(`fill ${s} ${v}`); },
    async press(s, k) { log.push(`press ${s} ${k}`); },
    async waitFor() { return true; },
    async find(sels) { return sels.find(exists) ?? null; },
    async detectBlock() { return detectBlockIn(url, await this.html()); },
    async close() { log.push("close"); },
  };
  let typed = "";
  const driver: BrowserDriver = { name: "fake", async newPage() { return page; }, async shutdown() {} };
  return { driver, log, cartQty: () => qty };
}
