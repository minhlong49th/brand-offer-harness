import type { CookieJar } from "tough-cookie";
import type { Fetcher, Probe } from "./probe.js";

export interface Picked { value: string; source: string; url: string; quote: string }

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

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
  if (org) return { value: clean(org), source: "jsonld_org", url: p.home, quote: `"name":"${org}"` };
  const og = $('meta[property="og:site_name"]').attr("content");
  if (og?.trim()) return { value: clean(og), source: "og_site_name", url: p.home, quote: `og:site_name="${og}"` };
  if (p.shopName) return { value: clean(p.shopName), source: "meta_json", url: `${new URL(p.home).origin}/meta.json`, quote: `"name":"${p.shopName}"` };
  const title = $("title").first().text();
  if (title.trim()) {
    const short = clean(title.split(/\s[|–—-]\s/)[0] ?? title);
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
  add($('meta[property="og:image"]').attr("content"), "og_image");
  return out;
}

const OK_TYPES = /^image\/(png|jpe?g|webp)\b/i;

/** Kiểm từng ứng viên bằng HEAD (hoặc GET khi HEAD bị từ chối): đúng loại ảnh, không quá 5 MB. Ảnh dưới 256 px chỉ dùng khi không còn ứng viên khác. */
export async function pickLogo(p: Pick<Probe, "$" | "jsonld" | "home">, jar: CookieJar, fetcher: Fetcher): Promise<{ logo: Picked | null; note?: string }> {
  const cands = logoCandidates(p);
  let small: Picked | null = null;
  for (const c of cands.slice(0, 5)) {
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
