import { NotAllowedError, assertAllowed } from "./allow.js";
import { get } from "./http.js";
import type { Fetcher } from "../pipeline/probe.js";

export interface SearchHit { title: string; url: string; snippet: string }

/**
 * Tìm web qua các dịch vụ trong SEARCH_PROVIDER: brave, serper (serper.dev, kết quả Google) và searchapi (searchapi.io, kết quả Google).
 * SEARCH_PROVIDER có thể là một tên ("serper") hoặc danh sách theo thứ tự ("serper,brave").
 * Dịch vụ nào có key mà không có trong danh sách thì được thử sau cùng, nên chỉ cần đặt key là có dự phòng.
 * Khi một dịch vụ trả 401/402/403 (sai key, hết hạn mức) thì nó bị bỏ đến hết lần chạy;
 * 429, lỗi 5xx hay lỗi mạng thì chuyển sang dịch vụ kế tiếp cho lượt tìm đó.
 * Kết quả trỏ tới domain theo dõi affiliate, link có tham số affiliate hay coupon site đang tắt bị bỏ trước khi tới agent.
 */
const KNOWN = ["brave", "serper", "searchapi"] as const;

function clean(v: string): string {
  return v.split("#")[0]!.trim().replace(/^["']|["']$/g, "").trim().toLowerCase();
}

/** Tên dịch vụ đầu tiên trong .env, bỏ phần ghi chú sau dấu # và khoảng trắng, chữ thường; trống thì là brave. */
export function searchProvider(raw = process.env.SEARCH_PROVIDER): string {
  return searchOrder(raw, true)[0] ?? "brave";
}

function hasKey(p: string): boolean {
  return p === "brave" ? Boolean(process.env.SEARCH_API_KEY) : p === "serper" ? Boolean(process.env.SERPER_API_KEY)
    : p === "searchapi" ? Boolean(process.env.SEARCHAPI_API_KEY) : false;
}

/** Thứ tự thử: các tên trong SEARCH_PROVIDER, rồi các dịch vụ khác có key. includeAll bỏ qua kiểm tra key. */
export function searchOrder(raw = process.env.SEARCH_PROVIDER, includeAll = false): string[] {
  const listed = clean(raw ?? "").split(/[,\s]+/).map(x => x.trim()).filter(Boolean);
  const order = listed.length ? [...listed] : ["brave"];
  for (const p of KNOWN) if (!order.includes(p) && hasKey(p)) order.push(p);
  const uniq = [...new Set(order)];
  return includeAll ? uniq : uniq.filter(hasKey);
}

/** Dịch vụ đã trả 401/402/403 trong tiến trình này: bỏ qua đến hết lần chạy. */
const dead = new Set<string>();
export function resetSearchState() { dead.clear(); }

class ProviderError extends Error {
  constructor(public provider: string, public status: number | null, msg: string) { super(msg); }
}

async function one(provider: string, q: string, count: number, f: Fetcher): Promise<SearchHit[]> {
  if (provider === "brave") {
    const key = process.env.SEARCH_API_KEY;
    if (!key) throw new ProviderError(provider, null, "Missing env SEARCH_API_KEY for brave");
    const res = await f(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${count}`,
      { accept: "application/json", headers: { "X-Subscription-Token": key } });
    if (!res.ok) throw new ProviderError(provider, res.status, `brave search HTTP ${res.status}`);
    const j: any = await res.json();
    return (j.web?.results ?? []).map((r: any) => ({ title: String(r.title ?? ""), url: String(r.url ?? ""), snippet: String(r.description ?? "") }));
  }
  if (provider === "serper") {
    const key = process.env.SERPER_API_KEY;
    if (!key) throw new ProviderError(provider, null, "Missing env SERPER_API_KEY for serper");
    const res = await f("https://google.serper.dev/search", { method: "POST", body: JSON.stringify({ q, num: count }),
      contentType: "application/json", accept: "application/json", headers: { "X-API-KEY": key } });
    if (!res.ok) throw new ProviderError(provider, res.status, `serper search HTTP ${res.status}`);
    const j: any = await res.json();
    return (j.organic ?? []).map((r: any) => ({ title: String(r.title ?? ""), url: String(r.link ?? ""), snippet: String(r.snippet ?? "") }));
  }
  if (provider === "searchapi") {
    const key = process.env.SEARCHAPI_API_KEY;
    if (!key) throw new ProviderError(provider, null, "Missing env SEARCHAPI_API_KEY for searchapi");
    const res = await f(`https://www.searchapi.io/api/v1/search?engine=google&q=${encodeURIComponent(q)}`,
      { accept: "application/json", headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new ProviderError(provider, res.status, `searchapi search HTTP ${res.status}`);
    const j: any = await res.json();
    return (j.organic_results ?? []).map((r: any) => ({ title: String(r.title ?? ""), url: String(r.link ?? ""), snippet: String(r.snippet ?? "") }));
  }
  throw new ProviderError(provider, null, `SEARCH_PROVIDER=${provider} is not wired yet; use brave, serper or searchapi`);
}

export async function search(q: string, opts: { count?: number; fetcher?: Fetcher; provider?: string } = {}): Promise<SearchHit[]> {
  const f = opts.fetcher ?? get;
  const count = opts.count ?? 8;
  const order = opts.provider ? [opts.provider] : searchOrder().filter(p => !dead.has(p));
  if (!order.length) throw new Error(dead.size
    ? `all search providers failed this run (${[...dead].join(", ")})`
    : "search not configured: set SEARCH_PROVIDER and its key in .env");
  let last: unknown;
  let hits: SearchHit[] | null = null;
  for (const p of order) {
    try { hits = await one(p, q, count, f); break; }
    catch (e) {
      last = e;
      if (opts.provider) throw e;
      const st = e instanceof ProviderError ? e.status : null;
      if (st === 401 || st === 402 || st === 403) dead.add(p);
      console.warn(`[search] ${p} failed (${e instanceof Error ? e.message : String(e)}); trying next provider`);
    }
  }
  if (!hits) throw last instanceof Error ? last : new Error(String(last));
  return hits.filter(h => {
    try { assertAllowed(new URL(h.url)); return true; }
    catch (e) { if (e instanceof NotAllowedError || e instanceof TypeError) return false; throw e; }
  }).slice(0, count);
}

/** true khi còn ít nhất một dịch vụ tìm kiếm có key và chưa hỏng, để không tốn lượt gọi model cho agent khi không tìm được gì. */
export function searchConfigured(): boolean {
  return searchOrder().some(p => !dead.has(p));
}
