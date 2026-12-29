import { cfg } from "../../config.js";
import { log } from "../../log.js";
import { robotsAllows } from "../../net/robots.js";
import { search, searchConfigured, type SearchHit } from "../../net/search.js";
import type { Candidate } from "../../schema.js";
import type { Fetcher } from "../probe.js";
import { goodshopUrl, parseGoodshop } from "./goodshop.js";
import { parseSlickdeals, slickdealsUrl } from "./slickdeals.js";
import { fetchSimplycodes, parseSimplycodes } from "./simplycodes.js";
import { LayoutError, parseHintPage, type SiteRules } from "./parse.js";

export const HINT_SITES: SiteRules[] = [
  { site: "tenereteam", host: "tenereteam.com", container: /(coupon|offer|deal)[-_]?(item|card|box|row|block)|^offer$|^coupon$/i, code: /(^|[-_ ])code([-_ ]|$)|coupon[-_]?code/i },
  { site: "hotdeals", host: "hotdeals.com", container: /(coupon|offer|deal)[-_]?(item|card|box|row|block|list-item)|^offer$|^coupon$/i, code: /(^|[-_ ])code([-_ ]|$)|coupon[-_]?code/i },
];

const lastAt = new Map<string, number>();
async function spaced(host: string, minS: number, sleep: (ms: number) => Promise<void>) {
  const wait = (lastAt.get(host) ?? 0) + minS * 1000 - Date.now();
  if (wait > 0) await sleep(wait);
  lastAt.set(host, Date.now());
}

const hostOf = (u: string) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } };
const onHost = (u: string, h: string) => { const x = hostOf(u); return x === h || x.endsWith(`.${h}`); };

/** Trang brand trên site gợi ý, tìm bằng web search site:, không đoán URL. Trang phải nhắc domain hoặc tên brand. */
async function findBrandPage(rules: SiteRules, brand: string, domain: string, find: typeof search, fetcher: Fetcher): Promise<SearchHit | null> {
  const hits = await find(`site:${rules.host} ${brand} coupon`, { count: 5, fetcher });
  const bare = domain.replace(/^www\./, "").toLowerCase();
  const name = brand.toLowerCase();
  return hits.find(h => onHost(h.url, rules.host) && `${h.title} ${h.url} ${h.snippet}`.toLowerCase().match(new RegExp(`${bare.split(".")[0]}|${name.replace(/[^a-z0-9]+/g, ".?")}`))) ?? null;
}

export interface HintResult { candidates: Candidate[]; review: string[] }

/** Lớp gợi ý: chỉ chạy cho site bật trong hints, theo robots.txt và min_interval_s, kết quả ghi hint_only. */
export async function collectHints(brand: string, domain: string, fetcher: Fetcher,
  deps: { search?: typeof search; sleep?: (ms: number) => Promise<void> } = {}): Promise<HintResult> {
  const c = cfg();
  const find = deps.search ?? search;
  const sleep = deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  const out: HintResult = { candidates: [], review: [] };
  // Goodshop: URL theo domain nên không tốn lượt tìm; 404 là trang chưa có store này, bỏ qua không ghi review.
  const gs = c.hints.goodshop;
  if (gs?.enabled) {
    try {
      const url = goodshopUrl(domain);
      if (!(await robotsAllows(url, fetcher))) out.review.push(`goodshop: robots.txt disallows ${new URL(url).pathname}`);
      else {
        await spaced("goodshop.com", gs.min_interval_s ?? 10, sleep);
        const res = await fetcher(url, { accept: "text/html" });
        if (res.status === 403 || res.status === 429) out.review.push(`goodshop: HTTP ${res.status}, skipped`);
        else if (res.ok) {
          const dropped: string[] = [];
          const found = parseGoodshop(url, await res.text(), undefined, { brand, domain }, dropped);
          out.candidates.push(...found);
          if (found.length) out.review.push(`goodshop: ${found.length} codes from structured data, unverified`);
          if (dropped.length) out.review.push(`goodshop: dropped ${dropped.length} codes for other stores or old dates: ${dropped.slice(0, 8).join(", ")}`);
        } else await res.body?.cancel().catch(() => undefined);
      }
    } catch (e) { out.review.push(`goodshop: ${String(e).slice(0, 120)}`); }
  }
  // SimplyCodes: API đối tác, slug là domain của store.
  const sc = c.hints.simplycodes;
  if (sc?.enabled) {
    try {
      await spaced("api.simplycodes.com", sc.min_interval_s ?? 5, sleep);
      const r = await fetchSimplycodes(domain.replace(/^www\./, ""), fetcher, { sleep, gapMs: (sc.min_interval_s ?? 5) * 1000 });
      if (r.status === 403 || r.status === 429 || r.status === 401) out.review.push(`simplycodes: HTTP ${r.status}, skipped`);
      else if (r.status && r.status !== 404) out.review.push(`simplycodes: HTTP ${r.status}`);
      const dropped: string[] = [];
      const found = r.bodies.flatMap(b => parseSimplycodes(b.body, b.url, {}, dropped));
      out.candidates.push(...found);
      if (found.length) out.review.push(`simplycodes: ${found.filter(x => x.kind === "code").length} codes and ${found.filter(x => x.kind === "deal").length} deals from the API, unverified`);
      if (dropped.length) out.review.push(`simplycodes: dropped ${dropped.length}: ${dropped.slice(0, 6).join(", ")}`);
    } catch (e) { out.review.push(`simplycodes: ${String(e).slice(0, 120)}`); }
  }
  // Slickdeals: RSS tìm theo tên brand, không cần web search.
  const sd = c.hints.slickdeals;
  if (sd?.enabled) {
    try {
      const url = slickdealsUrl(brand);
      if (!(await robotsAllows(url, fetcher))) out.review.push("slickdeals: robots.txt disallows the search feed");
      else {
        await spaced("slickdeals.net", sd.min_interval_s ?? 10, sleep);
        const res = await fetcher(url, { accept: "application/rss+xml, application/xml, text/xml" });
        if (res.status === 403 || res.status === 429) out.review.push(`slickdeals: HTTP ${res.status}, skipped`);
        else if (res.ok) {
          const dropped: string[] = [];
          const found = parseSlickdeals(await res.text(), { brand, domain }, {}, dropped);
          out.candidates.push(...found);
          if (found.length) out.review.push(`slickdeals: ${found.filter(x => x.kind === "code").length} codes and ${found.filter(x => x.kind === "deal").length} deals from the RSS feed, unverified`);
          if (dropped.length) out.review.push(`slickdeals: dropped ${dropped.length} posts: ${dropped.slice(0, 5).join("; ")}`);
        } else await res.body?.cancel().catch(() => undefined);
      }
    } catch (e) { out.review.push(`slickdeals: ${String(e).slice(0, 120)}`); }
  }
  if (!deps.search && !searchConfigured()) { out.review.push("hint sites skipped: search not configured"); return out; }
  for (const rules of HINT_SITES) {
    const h = c.hints[rules.site];
    if (!h?.enabled) continue;
    try {
      const hit = await findBrandPage(rules, brand, domain, find, fetcher);
      if (!hit) continue;
      if (!(await robotsAllows(hit.url, fetcher))) { out.review.push(`${rules.site}: robots.txt disallows ${new URL(hit.url).pathname}`); continue; }
      await spaced(rules.host, h.min_interval_s ?? 10, sleep);
      const res = await fetcher(hit.url, { accept: "text/html" });
      if (res.status === 403 || res.status === 429) { out.review.push(`${rules.site}: HTTP ${res.status}, skipped`); continue; }
      if (!res.ok) continue;
      out.candidates.push(...parseHintPage(rules, hit.url, await res.text(), domain));
    } catch (e) {
      if (e instanceof LayoutError) { out.review.push(e.message); log.warn({ site: rules.site }, e.message); }
      else out.review.push(`${rules.site}: ${String(e).slice(0, 120)}`);
    }
  }
  return out;
}

export const _resetHintSpacing = () => lastAt.clear();
