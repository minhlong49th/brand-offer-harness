import { cfg, type HarnessConfig } from "../config.js";
import type { BrowserDriver, BrowserPage } from "./driver.js";
import { PlaywrightDriver, RemoteCdpDriver } from "./playwright.js";

export function makeDriver(c: HarnessConfig = cfg()): BrowserDriver {
  const b = { ...c.browser, user_agent: c.user_agent };
  switch (b.engine) {
    case "playwright": return new PlaywrightDriver(b);
    case "remote_cdp": return new RemoteCdpDriver(b);
    default: throw new Error(`Unknown browser engine ${(b as { engine: string }).engine}`);
  }
}

/** Chỉ mở trình duyệt khi có brand cần, và giới hạn số trang mở cùng lúc theo browser.max_pages. */
export function lazyDriver(make: () => BrowserDriver = () => makeDriver(), maxPages = cfg().browser.max_pages): BrowserDriver {
  let d: BrowserDriver | undefined;
  let open = 0;
  const waiting: (() => void)[] = [];
  const acquire = () => new Promise<void>(r => { if (open < maxPages) { open++; r(); } else waiting.push(() => { open++; r(); }); });
  const release = () => { open--; waiting.shift()?.(); };
  return {
    name: "lazy",
    async newPage(ctx) {
      await acquire();
      try {
        d ??= make();
        const p = await d.newPage(ctx);
        const close = p.close.bind(p);
        let released = false;
        p.close = async () => { try { await close(); } finally { if (!released) { released = true; release(); } } };
        return p;
      } catch (e) { release(); throw e; }
    },
    async shutdown() { await d?.shutdown(); },
  };
}

export type { BrowserDriver, BrowserPage } from "./driver.js";
