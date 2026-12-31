import type { SearchHit } from "../net/search.js";
import { search as webSearch, searchConfigured } from "../net/search.js";
import { cleanName } from "./brand-info.js";
import type { Fetcher } from "./probe.js";

/**
 * Thông tin brand khi trang chủ bị chặn (400 trở lên). Chữ trên trang chặn không phải của brand, nên lấy từ kết quả tìm kiếm:
 * trước hết là tiêu đề và mô tả mà công cụ tìm kiếm lưu cho chính các trang của brand (site:domain), thêm trang khác nhắc
 * tới domain khi còn ít. Không gọi lại site đang chặn, không đổi IP hay trình duyệt (spec, mục C5).
 * Long (31/12/2026): mục tiêu chính là lấy được nhiều thông tin brand nhất cho trang coupon.
 */
export interface BlockedInfo {
  name: string | null;
  /** Nguồn cho about và để đoán market, brand_type. Trống khi không tìm được gì. */
  text: string;
  brandType: "dtc" | "saas" | null;
  ownHits: number;
  otherHits: number;
  review: string[];
}

const hostOf = (u: string) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
export const onDomain = (u: string, domain: string) => { const h = hostOf(u); return h === domain || h.endsWith(`.${domain}`); };

/** Tên brand từ tiêu đề kết quả trang chủ: phần trước dấu |, –, — hoặc -. */
export function nameFromTitle(title: string): string | null {
  const t = title.split(/\s[|–—-]\s/)[0]?.trim() ?? "";
  if (!t || /^(home|homepage|welcome|access denied|just a moment)$/i.test(t)) return null;
  return cleanName(t);
}

/** Đoán dtc hay saas từ chữ của kết quả tìm kiếm. Hòa hoặc không có dấu hiệu thì null. */
export function brandTypeFromText(text: string): "dtc" | "saas" | null {
  const saas = (text.match(/\b(free trial|per month|\/mo\b|per user|pricing plans?|subscription plans?|software|saas|sign up free|start (your )?free|api\b|dashboard|no credit card)/gi) ?? []).length;
  const dtc = (text.match(/\b(shop now|shop (our|the)|add to cart|free shipping|ships? (to|within|worldwide)|our products|buy (now|online)|handmade|collection|store\b)/gi) ?? []).length;
  if (saas > dtc) return "saas";
  if (dtc > saas) return "dtc";
  return null;
}

const line = (h: SearchHit) => `- ${h.title.trim()}: ${h.snippet.replace(/\s+/g, " ").trim()} (${h.url})`;

export async function blockedBrandInfo(domain: string, deps: { search?: typeof webSearch; fetcher?: Fetcher; configured?: () => boolean } = {}): Promise<BlockedInfo> {
  const find = deps.search ?? webSearch;
  const configured = deps.configured ?? (deps.search ? () => true : searchConfigured);
  const out: BlockedInfo = { name: null, text: "", brandType: null, ownHits: 0, otherHits: 0, review: [] };
  if (!configured()) { out.review.push("blocked_search_skipped: search not configured"); return out; }
  const bare = domain.toLowerCase().replace(/^www\./, "");
  const stem = bare.split(".")[0]!;
  const own: SearchHit[] = [];
  const other: SearchHit[] = [];
  const add = (hits: SearchHit[]) => {
    for (const h of hits) {
      if (!h.snippet?.trim() && !h.title?.trim()) continue;
      if (onDomain(h.url, bare)) { if (!own.some(o => o.url === h.url)) own.push(h); }
      else if (`${h.title} ${h.snippet} ${h.url}`.toLowerCase().includes(stem) && !other.some(o => o.url === h.url)) other.push(h);
    }
  };
  try {
    add(await find(`site:${bare}`, { count: 8, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}) }));
    if (own.length < 3) add(await find(`"${bare}"`, { count: 8, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}) }));
  } catch (e) { out.review.push(`blocked_search_failed: ${String(e).slice(0, 120)}`); }
  const others = other.slice(0, 3);
  out.ownHits = own.length; out.otherHits = others.length;
  if (!own.length && !others.length) { out.review.push("blocked_search_empty: no search results for the brand"); return out; }
  const home = own.find(h => { try { const p = new URL(h.url).pathname; return p === "/" || p === ""; } catch { return false; } }) ?? own[0];
  out.name = home ? nameFromTitle(home.title) : null;
  out.text = [
    own.length ? `Search result titles and descriptions of the brand's own pages on ${bare}:\n${own.slice(0, 8).map(line).join("\n")}` : "",
    others.length ? `Other pages that mention ${bare}:\n${others.map(line).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
  out.brandType = brandTypeFromText(own.length ? own.map(h => `${h.title} ${h.snippet}`).join(" ") : out.text);
  return out;
}
