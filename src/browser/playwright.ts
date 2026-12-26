import { assertAllowed } from "../net/allow.js";
import { assertSafeClick, assertSafeField, detectBlockIn, isCheckoutUrl, UnsafeActionError,
  type BrowserDriver, type BrowserPage, type FieldAttrs } from "./driver.js";

export interface BrowserCfg { engine: "playwright" | "remote_cdp"; headless: boolean; page_timeout_ms: number; max_pages: number; cdp_url?: string | undefined; user_agent?: string }

/* Playwright là optionalDependency: chỉ nạp khi thật sự cần trình duyệt, để môi trường không có Chromium vẫn chạy được HTTP. */
async function loadPlaywright(): Promise<any> {
  const name = "playwright";
  try { return await import(name); }
  catch { throw new Error("playwright is not installed: run `pnpm add playwright && pnpm exec playwright install chromium`"); }
}

class PwPage implements BrowserPage {
  constructor(private p: any, private ctx: any, private timeoutMs: number) {}
  async goto(url: string, opts?: { timeoutMs?: number }) {
    assertAllowed(new URL(url));
    if (isCheckoutUrl(url)) throw new UnsafeActionError("refused to open checkout");
    const r = await this.p.goto(url, { timeout: opts?.timeoutMs ?? this.timeoutMs, waitUntil: "domcontentloaded" });
    await this.p.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => undefined);
    return { status: r?.status() ?? null };
  }
  url() { return this.p.url() as string; }
  html() { return this.p.content() as Promise<string>; }
  text() { return this.p.evaluate(() => document.body?.innerText ?? "") as Promise<string>; }
  async click(selector: string) {
    const el = this.p.locator(selector).first();
    const label = String(await el.innerText({ timeout: 3000 }).catch(() => "") || await el.getAttribute("value").catch(() => "") || "");
    assertSafeClick(label, await el.getAttribute("href").catch(() => null));
    await el.click({ timeout: 5000 });
    await this.p.waitForLoadState("domcontentloaded", { timeout: 10000 }).catch(() => undefined);
    if (isCheckoutUrl(this.p.url())) { await this.p.goBack().catch(() => undefined); throw new UnsafeActionError("click led to checkout"); }
  }
  async fill(selector: string, value: string) {
    const el = this.p.locator(selector).first();
    const a: FieldAttrs = await el.evaluate((e: any) => ({ type: e.type, name: e.name, id: e.id, autocomplete: e.autocomplete,
      placeholder: e.placeholder, ariaLabel: e.getAttribute("aria-label") }));
    assertSafeField(a);
    await el.fill(value, { timeout: 5000 });
  }
  async press(selector: string, key: string) { await this.p.locator(selector).first().press(key, { timeout: 5000 }); }
  async waitFor(s: string, timeoutMs: number) {
    const loc = /^[#.\[a-z]/i.test(s) && !/\s{2,}/.test(s) ? this.p.locator(s) : this.p.getByText(s);
    return loc.first().waitFor({ timeout: timeoutMs }).then(() => true, () => false);
  }
  async find(selectors: string[]) {
    for (const s of selectors) if (await this.p.locator(s).first().isVisible().catch(() => false)) return s;
    return null;
  }
  async detectBlock() { return detectBlockIn(this.url(), await this.html()); }
  async close() { await this.ctx.close().catch(() => undefined); }
}

export class PlaywrightDriver implements BrowserDriver {
  name = "playwright";
  private browser: any;
  constructor(protected c: BrowserCfg) {}
  protected async launch(pw: any) { return pw.chromium.launch({ headless: this.c.headless }); }
  async newPage(ctx: { domain: string; locale?: string }): Promise<BrowserPage> {
    this.browser ??= await this.launch(await loadPlaywright());
    // Mỗi brand một context mới: cookie và giỏ không dùng lại giữa các brand.
    const context = await this.browser.newContext({ locale: ctx.locale ?? "en-US", userAgent: this.c.user_agent });
    const page = await context.newPage();
    page.setDefaultTimeout(this.c.page_timeout_ms);
    return new PwPage(page, context, this.c.page_timeout_ms);
  }
  async shutdown() { await this.browser?.close().catch(() => undefined); this.browser = undefined; }
}

/** Nối tới một Chromium chạy nơi khác qua CDP (ví dụ container riêng). Vẫn đi qua cùng PwPage nên cùng luật an toàn. */
export class RemoteCdpDriver extends PlaywrightDriver {
  override name = "remote_cdp";
  protected override async launch(pw: any) {
    if (!this.c.cdp_url) throw new Error("browser.cdp_url is required for remote_cdp");
    return pw.chromium.connectOverCDP(this.c.cdp_url);
  }
}
