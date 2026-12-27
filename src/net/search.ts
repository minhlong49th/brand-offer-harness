import { NotAllowedError, assertAllowed } from "./allow.js";
import { get } from "./http.js";
import type { Fetcher } from "../pipeline/probe.js";

export interface SearchHit { title: string; url: string; snippet: string }

/**
 * Tìm web qua dịch vụ đặt trong SEARCH_PROVIDER: brave (mặc định) hoặc serper (dự phòng, kết quả Google).
 * Kết quả trỏ tới domain theo dõi affiliate, link có tham số affiliate hay coupon site đang tắt bị bỏ trước khi tới agent.
 */
/** Tên dịch vụ tìm kiếm trong .env, bỏ phần ghi chú sau dấu # và khoảng trắng, chữ thường; trống thì là brave. */
export function searchProvider(raw = process.env.SEARCH_PROVIDER): string {
  const v = (raw ?? "").split("#")[0]!.trim().replace(/^["']|["']$/g, "").toLowerCase();
  return v || "brave";
}

export async function search(q: string, opts: { count?: number; fetcher?: Fetcher; provider?: string } = {}): Promise<SearchHit[]> {
  const provider = opts.provider ?? searchProvider();
  const f = opts.fetcher ?? get;
  const count = opts.count ?? 8;
  let hits: SearchHit[];
  if (provider === "brave") {
    const key = process.env.SEARCH_API_KEY;
    if (!key) throw new Error("Missing env SEARCH_API_KEY for SEARCH_PROVIDER=brave");
    const res = await f(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${count}`,
      { accept: "application/json", headers: { "X-Subscription-Token": key } });
    if (!res.ok) throw new Error(`brave search HTTP ${res.status}`);
    const j: any = await res.json();
    hits = (j.web?.results ?? []).map((r: any) => ({ title: String(r.title ?? ""), url: String(r.url ?? ""), snippet: String(r.description ?? "") }));
  } else if (provider === "serper") {
    const key = process.env.SERPER_API_KEY;
    if (!key) throw new Error("Missing env SERPER_API_KEY for SEARCH_PROVIDER=serper");
    const res = await f("https://google.serper.dev/search", { method: "POST", body: JSON.stringify({ q, num: count }),
      contentType: "application/json", accept: "application/json", headers: { "X-API-KEY": key } });
    if (!res.ok) throw new Error(`serper search HTTP ${res.status}`);
    const j: any = await res.json();
    hits = (j.organic ?? []).map((r: any) => ({ title: String(r.title ?? ""), url: String(r.link ?? ""), snippet: String(r.snippet ?? "") }));
  } else {
    throw new Error(`SEARCH_PROVIDER=${provider} is not wired yet; use brave or serper`);
  }
  return hits.filter(h => {
    try { assertAllowed(new URL(h.url)); return true; }
    catch (e) { if (e instanceof NotAllowedError || e instanceof TypeError) return false; throw e; }
  }).slice(0, count);
}

/** true khi SEARCH_PROVIDER có key, để không tốn lượt gọi model cho agent khi không tìm được gì. */
export function searchConfigured(): boolean {
  const p = searchProvider();
  return p === "brave" ? Boolean(process.env.SEARCH_API_KEY) : p === "serper" ? Boolean(process.env.SERPER_API_KEY) : false;
}
