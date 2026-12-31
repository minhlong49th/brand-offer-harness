import { CookieJar } from "tough-cookie";
import { get as httpGet } from "../net/http.js";
import { pickLogo, pickName } from "./brand-info.js";
import { collectPages, type Page } from "./collect-pages.js";
import { decideBrandType, decideMarketWithDomain, foreignCcTld } from "./decide.js";
import { isProductLd, probe, type Fetcher, type Probe } from "./probe.js";
import { resolveLink } from "./resolve-link.js";

export interface BrandDraft {
  domain: string;
  affiliate_link: string;
  platform: string;
  currency: string | null;
  presentment_currency: string | null;
  /** Host để đọc trang và thử giỏ: subdomain trong link (store.feiyu-tech.com) khi nó đọc được, không thì bằng domain. */
  host?: string;
  /** HTTP status của trang chủ; từ 400 trở lên là trang bị chặn hoặc lỗi, không phải nội dung của store. */
  home_status: number;
  /** Trang chủ trả 3xx không có trang đích, hoặc gần như không có chữ (trang dựng bằng JS): xử lý như trang bị chặn. */
  home_unreadable?: boolean;
  /** lang của thẻ html trang chủ, cho model đoán brand (sửa D). */
  lang?: string | null;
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
  const notes: string[] = [];
  // Store nằm trên subdomain của link (store.feiyu-tech.com, intl.nubia.com, try.virtualemdr.com): đọc host đó trước, vì domain
  // gốc thường là site công ty không có tiền tệ hay sản phẩm (lô 7, 8). Host đó lỗi hoặc gần như trống thì quay về domain gốc.
  const landingHost = new URL(r.landing).hostname.toLowerCase().replace(/^www\./, "");
  let jar = new CookieJar();
  let p: Probe | null = null;
  let host = r.domain;
  if (landingHost !== r.domain && landingHost.endsWith(`.${r.domain}`)) {
    const lp = await probe(landingHost, jar, fetcher).catch(() => null);
    // Chỉ dùng subdomain khi nó là cửa hàng hoặc có đủ chữ để đọc: app.mobilemonkey.com là khung app nhỏ (71 ký tự, HTML ngắn),
    // không phải trang của brand (lần chạy lại 31/12/2026).
    const usable = lp && lp.status < 400 && !unreadable(lp) && (lp.platform !== "other" || lp.text.length >= 500);
    if (lp && usable) { p = lp; host = landingHost; notes.push(`host_subdomain: ${landingHost}`); }
    else jar = new CookieJar();
  }
  p ??= await probe(r.domain, jar, fetcher);
  if (p.status >= 400) notes.push(`home_status_${p.status}`);
  const unread = p.status < 400 && unreadable(p);
  if (unread) notes.push(`home_unreadable: HTTP ${p.status}, ${p.text.length} characters of text`);
  // Trang lỗi (403, 429, trang chặn bot) không phải trang của store: không đoán market từ chữ trên đó.
  // Lần chạy 8 đoán drinksupermarket.com là US từ lang="en-us" của trang 403.
  const m = decideMarketWithDomain(p.currency, p.status >= 400 || unread ? { lang: null, domain: p.domain } : p);
  const bt = unread ? null : decideBrandType(p);
  // SaaS bán toàn cầu: site tiếng Anh không cho biết nước thì đoán US, như luật cho brand bị chặn (Long duyệt 31/12/2026).
  if (!m.market && bt === "saas" && (!p.lang || p.lang.startsWith("en")) && !foreignCcTld(p.domain)) {
    m.market = "US"; m.reason = "guessed: SaaS, English site, no country shown";
  }
  if (!m.market) notes.push("market_unknown");
  else if (m.reason.startsWith("guessed")) notes.push(`market_guessed: ${m.market} (${m.reason.slice(9)})`);
  if (!bt) notes.push("brand_type_unknown");
  // Trang chủ 400 trở lên (403 chặn bot, 429, 5xx): tên, logo và link trên đó là của trang chặn, nên không dùng và không đi
  // tiếp vào các link đó. research() lấy thông tin brand từ kết quả tìm kiếm thay vào (Long, 31/12/2026).
  // Trang không đọc được (3xx không có trang đích, trang JS gần như không có chữ) cũng đi đường đó.
  const blocked = p.status >= 400 || unread;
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
      domain: r.domain, host, affiliate_link: link, platform: p.platform, currency: p.currency,
      presentment_currency: p.presentmentCurrency, home_status: p.status, ...(unread ? { home_unreadable: true } : {}),
      market: m.market, brand_type: bt, lang: p.lang,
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

/**
 * Trang chủ không có nội dung để đọc: 3xx mà fetch không đi tiếp được (flashrouters.com trả 307 với 27 ký tự), hoặc site không
 * phải nền tảng bán hàng, không có JSON-LD sản phẩm mà chữ dưới 500 ký tự (goldfishdistro.com dựng trang bằng JS).
 */
export function unreadable(p: Pick<Probe, "status" | "platform" | "jsonld" | "text" | "html">): boolean {
  if (p.status >= 300 && p.status < 400) return true;
  // HTML từ 5.000 ký tự mà chữ hiện ra dưới 500: trang là khung script, chữ do JS vẽ sau. Trang nhỏ thật (ít HTML) vẫn được đọc.
  return p.platform === "other" && !p.jsonld.some(isProductLd) && p.text.length < 500 && p.html.length >= 5000;
}
