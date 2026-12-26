/**
 * Mọi chỗ cần trình duyệt chỉ gọi qua interface này (mục C5 của spec). Đổi engine bằng cấu hình, không sửa pipeline.
 * Luật an toàn nằm ở đây để engine nào cũng phải theo: không vượt kiểm tra bot, không nhập thông tin cá nhân,
 * không bấm nút thanh toán, không mở trang checkout.
 */
export type Block = "captcha" | "bot_wall" | "login_wall";

export interface BrowserPage {
  goto(url: string, opts?: { timeoutMs?: number }): Promise<{ status: number | null }>;
  url(): string;
  html(): Promise<string>;
  text(): Promise<string>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  press(selector: string, key: string): Promise<void>;
  waitFor(selectorOrText: string, timeoutMs: number): Promise<boolean>;
  find(selectors: string[]): Promise<string | null>;   // selector đầu tiên có trên trang
  detectBlock(): Promise<Block | null>;
  close(): Promise<void>;
}

export interface BrowserDriver {
  name: string;
  newPage(ctx: { domain: string; locale?: string }): Promise<BrowserPage>;
  shutdown(): Promise<void>;
}

export class UnsafeActionError extends Error {}

export interface FieldAttrs { type?: string | null; name?: string | null; id?: string | null; autocomplete?: string | null; placeholder?: string | null; ariaLabel?: string | null }

const SENSITIVE = /(e-?mail|phone|\btel\b|mobile|address|street|postal|postcode|\bzip\b|card|\bcc-|cvc|cvv|expir|password|passw|\bpwd\b|given-name|family-name|first.?name|last.?name|full.?name|birth|ssn)/i;

/** fill() chỉ được gõ vào ô code giảm giá. Ô email, địa chỉ, điện thoại, thẻ hay mật khẩu bị từ chối. */
export function assertSafeField(a: FieldAttrs): void {
  const type = (a.type ?? "").toLowerCase();
  if (["email", "tel", "password", "hidden", "file"].includes(type)) throw new UnsafeActionError(`refused to fill a ${type} field`);
  const words = [a.name, a.id, a.autocomplete, a.placeholder, a.ariaLabel].filter(Boolean).join(" ");
  if (SENSITIVE.test(words)) throw new UnsafeActionError(`refused to fill field "${words.slice(0, 60)}"`);
}

const PAY = /(check ?out|place order|pay now|buy now|complete (order|purchase)|submit order|express|shop pay|paypal|apple pay|google pay|thanh toán|đặt hàng)/i;

/** click() không bấm nút thanh toán hay checkout. */
export function assertSafeClick(label: string, href?: string | null): void {
  if (PAY.test(label)) throw new UnsafeActionError(`refused to click "${label.slice(0, 40)}"`);
  if (href && isCheckoutUrl(href)) throw new UnsafeActionError("refused to open checkout");
}

/** Trang checkout (Shopify /checkouts, Woo /checkout, ...). Trang giỏ của Magento /checkout/cart không tính. */
export function isCheckoutUrl(u: string): boolean {
  let path = u;
  try { path = new URL(u, "https://x.invalid").pathname; } catch { /* giữ nguyên */ }
  return /\/checkouts?(\/|$)/i.test(path) && !/\/checkout\/cart\/?$/i.test(path);
}

/** Nhận ra trang CAPTCHA, chặn bot hoặc bắt đăng nhập. Gặp là dừng, không thử vượt. */
export function detectBlockIn(url: string, html: string): Block | null {
  const h = html.slice(0, 200_000);
  if (/(g-recaptcha|hcaptcha|cf-turnstile|captcha-delivery|px-captcha|arkoselabs|funcaptcha)/i.test(h)) return "captcha";
  if (/(just a moment\.\.\.|attention required|cf-chl-|verify you are human|access denied|request unsuccessful\. incapsula|you have been blocked)/i.test(h)) return "bot_wall";
  let path = "";
  try { path = new URL(url).pathname; } catch { /* bỏ qua */ }
  if (/\/(account\/)?(login|signin|sign-in)\b/i.test(path) && /type=["']?password/i.test(h)) return "login_wall";
  return null;
}
