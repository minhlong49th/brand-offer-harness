import type { CookieJar } from "tough-cookie";
import type { Fetcher, Probe } from "./probe.js";

export interface Picked { value: string; source: string; url: string; quote: string }

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

const NAMED: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", reg: "", trade: "", copy: "" };

/** Giải HTML entity, kể cả entity bị mã hoá hai lần như &amp;#39;. */
export function decodeEntities(s: string): string {
  let out = s;
  for (let i = 0; i < 3; i++) {
    const next = out.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
      }
      const v = NAMED[e.toLowerCase()];
      return v === undefined ? m : v;
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

const LEGAL = /[\s,]+(inc|incorporated|llc|l\.l\.c|ltd|limited|co|corp|corporation|gmbh|pty\.?\s*ltd|plc|s\.?r\.?l|bv|ag)\.?$/i;

/** Tên brand để hiển thị: bỏ entity, ký hiệu ® ™ ©, đuôi pháp lý (Inc, LLC, Ltd...) và 's đứng trước đuôi đó. */
export function cleanName(raw: string): string {
  let s = clean(decodeEntities(raw).replace(/[®™©]/g, ""));
  let cut = false;
  for (let i = 0; i < 2 && LEGAL.test(s); i++) { s = s.replace(LEGAL, "").trim(); cut = true; }
  if (cut) s = s.replace(/['’]s$/i, "").trim();
  return s || clean(decodeEntities(raw));
}

function ldOrg(ld: unknown[]): { name?: string; logo?: string } {
  for (const x of ld) {
    const t = (x as { "@type"?: unknown })["@type"];
    const types = Array.isArray(t) ? t : [t];
    if (types.some(v => v === "Organization" || v === "Corporation" || v === "Store" || v === "OnlineStore")) {
      const o = x as { name?: unknown; logo?: unknown };
      const logo = typeof o.logo === "string" ? o.logo : (o.logo as { url?: unknown } | undefined)?.url;
      return { name: typeof o.name === "string" ? o.name : undefined, logo: typeof logo === "string" ? logo : undefined };
    }
  }
  return {};
}

/** Tên brand: JSON-LD Organization.name, og:site_name, meta.json name, rồi <title> đã cắt phần sau | hoặc -. */
export function pickName(p: Pick<Probe, "$" | "jsonld" | "shopName" | "home">): Picked | null {
  const $ = p.$;
  const org = ldOrg(p.jsonld).name;
  if (org) return { value: cleanName(org), source: "jsonld_org", url: p.home, quote: `"name":"${org}"` };
  const og = $('meta[property="og:site_name"]').attr("content");
  if (og?.trim()) return { value: cleanName(og), source: "og_site_name", url: p.home, quote: `og:site_name="${og}"` };
  if (p.shopName) return { value: cleanName(p.shopName), source: "meta_json", url: `${new URL(p.home).origin}/meta.json`, quote: `"name":"${p.shopName}"` };
  const title = $("title").first().text();
  if (title.trim()) {
    const short = cleanName(title.split(/\s[|–—-]\s/)[0] ?? title);
    return { value: short, source: "title", url: p.home, quote: `<title>${clean(title)}</title>` };
  }
  return null;
}

export interface LogoCandidate { url: string; source: string; size?: number }

/** Ứng viên logo theo thứ tự ưu tiên; SVG, GIF, ICO bị bỏ vì importer của coupon-aggregator từ chối. */
export function logoCandidates(p: Pick<Probe, "$" | "jsonld" | "home">): LogoCandidate[] {
  const $ = p.$;
  const abs = (h: string) => { try { return new URL(h, p.home).href; } catch { return null; } };
  const out: LogoCandidate[] = [];
  const add = (h: string | undefined, source: string, size?: number) => {
    const u = h ? abs(h) : null;
    if (!u || !u.startsWith("https://")) return;
    if (/\.(svg|gif|ico)(\?|$)/i.test(u)) return;
    if (!out.some(c => c.url === u)) out.push({ url: u, source, size });
  };
  add(ldOrg(p.jsonld).logo, "jsonld_logo");
  $('link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]').each((_, el) =>
    add($(el).attr("href"), "apple_touch_icon", Number(($(el).attr("sizes") ?? "180x180").split("x")[0])));
  const icons = $('link[rel="icon"], link[rel="shortcut icon"]').map((_, el) => ({
    href: $(el).attr("href"), size: Number(($(el).attr("sizes") ?? "0x0").split("x")[0]) || 0,
  })).get().sort((a, b) => b.size - a.size);
  for (const i of icons) add(i.href, "icon", i.size || undefined);
  // Ảnh logo trên header (theme Shopify: .header__heading-logo; nhiều site: img có class hoặc alt chứa "logo").
  const best = (el: Parameters<typeof $>[0]) => {
    const set = $(el).attr("srcset") ?? $(el).attr("data-srcset");
    if (set) {
      const parts = set.split(",").map(x => x.trim().split(/\s+/)).map(([u, w]) => ({ u, w: parseInt(w ?? "0", 10) || 0 }));
      parts.sort((a, b) => b.w - a.w);
      if (parts[0]?.u) return parts[0].u;
    }
    return $(el).attr("src") ?? $(el).attr("data-src");
  };
  $('header img[class*="logo" i], header [class*="logo" i] img, img[class*="logo" i], img[alt*="logo" i], [itemprop="logo"]').slice(0, 4)
    .each((_, el) => add(($(el).attr("content") ?? best(el)) || undefined, "header_logo"));
  add($('meta[property="og:image"]').attr("content"), "og_image");
  return out;
}

const OK_TYPES = /^image\/(png|jpe?g|webp)\b/i;

/** Kiểm từng ứng viên bằng HEAD (hoặc GET khi HEAD bị từ chối): đúng loại ảnh, không quá 5 MB. Ảnh dưới 256 px chỉ dùng khi không còn ứng viên khác. */
export async function pickLogo(p: Pick<Probe, "$" | "jsonld" | "home">, jar: CookieJar, fetcher: Fetcher): Promise<{ logo: Picked | null; note?: string }> {
  const cands = logoCandidates(p);
  let small: Picked | null = null;
  for (const c of cands.slice(0, 8)) {
    try {
      const res = await fetcher(c.url, { jar, accept: "image/*" });
      const type = res.headers.get("content-type") ?? "";
      const len = Number(res.headers.get("content-length") ?? 0);
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok || !OK_TYPES.test(type) || len > 5 * 1024 * 1024) continue;
      const picked = { value: c.url, source: c.source, url: p.home, quote: `${c.source} ${c.url}` };
      if (c.size !== undefined && c.size < 256) { small ??= picked; continue; }
      return { logo: picked };
    } catch { continue; }
  }
  if (small) return { logo: small, note: "logo_small" };
  return { logo: null, note: "logo_missing" };
}
