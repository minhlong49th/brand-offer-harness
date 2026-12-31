import { CookieJar } from "tough-cookie";
import { get as httpGet } from "../net/http.js";
import { pickLogo, pickName } from "./brand-info.js";
import { collectPages, type Page } from "./collect-pages.js";
import { decideBrandType, decideMarketWithDomain } from "./decide.js";
import { probe, type Fetcher } from "./probe.js";
import { resolveLink } from "./resolve-link.js";

export interface BrandDraft {
  domain: string;
  affiliate_link: string;
  platform: string;
  currency: string | null;
  presentment_currency: string | null;
  /** HTTP status của trang chủ; từ 400 trở lên là trang bị chặn hoặc lỗi, không phải nội dung của store. */
  home_status: number;
  market: string | null;
  brand_type: "dtc" | "saas" | null;
  brand: string | null;
  logo: string | null;
  evidence: Record<string, { url: string; quote: string; source?: string }>;
  notes: string[];
  pages: Page[];
  /** Handle của các collection có link trên header, menu và footer trang chủ, theo thứ tự xuất hiện. */
  nav_collections?: string[];
}

export type StepResult = { ok: true; draft: BrandDraft } | { ok: false; review: string; link: string };

/** C2 bước 1–5: domain, nền tảng, tiền tệ, market, brand_type, tên, logo, trang có offer. Không gọi model. */
export async function brandStep(link: string, fetcher: Fetcher = httpGet): Promise<StepResult> {
  const r = resolveLink(link);
  if ("needs_domain" in r) return { ok: false, review: `needs_domain (${r.network}): ${r.reason}`, link };
  const jar = new CookieJar();
  const p = await probe(r.domain, jar, fetcher);
  const notes: string[] = [];
  if (p.status >= 400) notes.push(`home_status_${p.status}`);
  // Trang lỗi (403, 429, trang chặn bot) không phải trang của store: không đoán market từ chữ trên đó.
  // Lần chạy 8 đoán drinksupermarket.com là US từ lang="en-us" của trang 403.
  const m = decideMarketWithDomain(p.currency, p.status >= 400 ? { lang: null, domain: p.domain } : p);
  if (!m.market) notes.push("market_unknown");
  else if (m.reason.startsWith("guessed")) notes.push(`market_guessed: ${m.market} (${m.reason.slice(9)})`);
  const bt = decideBrandType(p);
  if (!bt) notes.push("brand_type_unknown");
  // Trang chủ 400 trở lên (403 chặn bot, 429, 5xx): tên, logo và link trên đó là của trang chặn, nên không dùng và không đi
  // tiếp vào các link đó. research() lấy thông tin brand từ kết quả tìm kiếm thay vào (Long, 31/12/2026).
  const blocked = p.status >= 400;
  const name = blocked ? null : pickName(p);
  const logo = blocked ? { logo: null, note: "logo_skipped_home_blocked" } : await pickLogo(p, jar, fetcher);
  if (logo.note) notes.push(logo.note);
  const pages = blocked ? [] : await collectPages(p, jar, fetcher);
  if (pages.some(x => x.jsRendered)) notes.push("js_rendered_page");
  const evidence: BrandDraft["evidence"] = { market: { url: p.home, quote: m.reason } };
  if (name) evidence.brand = { url: name.url, quote: name.quote, source: name.source };
  if (logo.logo) evidence.logo = { url: logo.logo.url, quote: logo.logo.quote, source: logo.logo.source };
  return {
    ok: true,
    draft: {
      domain: r.domain, affiliate_link: link, platform: p.platform, currency: p.currency,
      presentment_currency: p.presentmentCurrency, home_status: p.status, market: m.market, brand_type: bt,
      brand: name?.value ?? null, logo: logo.logo?.value ?? null, evidence, notes, pages,
      nav_collections: navCollections(p.navHrefs),
    },
  };
}

/** Lấy handle /collections/<handle> từ các link điều hướng, bỏ trùng, giữ thứ tự. */
export function navCollections(hrefs: string): string[] {
  const out: string[] = [];
  for (const m of hrefs.matchAll(/\/collections\/([a-z0-9][a-z0-9-]*)(?=[/?#"'\s]|$)/gi)) {
    const h = m[1]!.toLowerCase();
    if (!out.includes(h)) out.push(h);
  }
  return out;
}
