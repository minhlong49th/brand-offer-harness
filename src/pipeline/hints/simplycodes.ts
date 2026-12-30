import type { Candidate } from "../../schema.js";
import type { Fetcher } from "../probe.js";

type DiscountType = Candidate["discount_type"];

/**
 * API của SimplyCodes. Long được admin SimplyCodes cho phép dùng như đối tác (29/12/2026). Header gửi kèm đọc từ biến
 * môi trường SIMPLYCODES_X_SOURCE (mặc định "extension", theo hướng dẫn của Long) và SIMPLYCODES_API_KEY nếu họ cấp key.
 */
export const SC_API = "https://api.simplycodes.com";
export const simplycodesUrl = (slug: string, cursor: number, perPage: number, filter = "top") =>
  `${SC_API}/v2/promotion/mdp/codes?slug=${encodeURIComponent(slug)}&filter=${filter}&cursor=${cursor}&perPage=${perPage}`;

export function simplycodesHeaders(env = process.env): Record<string, string> {
  const h: Record<string, string> = { "X-Source": env.SIMPLYCODES_X_SOURCE || "extension" };
  if (env.SIMPLYCODES_API_KEY) h.Authorization = `Bearer ${env.SIMPLYCODES_API_KEY}`;
  return h;
}

interface ScPromo {
  code?: unknown; title?: unknown; isCode?: unknown; health?: unknown; successRate?: unknown;
  lastWorkedOn?: unknown; totalVerifications?: unknown; numSuccess?: unknown;
  promotionDetails?: { minorderText?: unknown; restrictionsText?: unknown; whatText?: unknown; percentOff?: unknown;
    isFreeshipping?: unknown; isFreebie?: unknown; endDate?: unknown; expirationDate?: unknown } | null;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

function discountOf(p: ScPromo, text: string): { discount_type: DiscountType; value: number | null } {
  const d = p.promotionDetails ?? {};
  const pct = num(d.percentOff);
  if (pct !== null && pct > 0 && pct <= 100) return { discount_type: /up to/i.test(text) ? "up_to_percent" : "percent", value: pct };
  let m = text.match(/up to\s+(\d{1,2})\s?%/i);
  if (m) return { discount_type: "up_to_percent", value: Number(m[1]) };
  m = text.match(/(\d{1,2})\s?%\s*(off|discount)/i);
  if (m) return { discount_type: "percent", value: Number(m[1]) };
  m = text.match(/[$£€]\s?(\d+(?:\.\d{2})?)\s*off/i);
  if (m) return { discount_type: "amount", value: Number(m[1]) };
  if (d.isFreeshipping === true || /free (shipping|delivery)/i.test(text)) return { discount_type: "free_shipping", value: null };
  return { discount_type: "other", value: null };
}

const CODE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/;

/**
 * Promotion của SimplyCodes ra candidate hint_only (code vẫn phải qua thử giỏ). Bỏ mã health red, mã không làm việc
 * trong maxAgeDays ngày, và mã dùng một lần. successRate âm nghĩa là chưa test, không phải mã xấu. redirectUrl
 * (link affiliate của SimplyCodes) không bao giờ được dùng làm target_url.
 */
/**
 * Điểm chất lượng của một promotion để chọn mã thử giỏ trước: health, tỷ lệ thành công, lần cuối còn chạy, số lần test.
 * successRate âm (chưa test) tính như 0,3. successRate có thể là 0..1 hoặc 0..100.
 */
export function scQuality(p: { health?: unknown; successRate?: unknown; lastWorkedOn?: unknown; totalVerifications?: unknown }, now = new Date()): number {
  const health = str(p.health).toLowerCase();
  const h = health === "green" ? 1 : health === "yellow" ? 0.5 : 0.4;
  const sr = num(p.successRate);
  const s = sr === null || sr < 0 ? 0.3 : sr > 1 ? Math.min(sr / 100, 1) : sr;
  const last = Date.parse(str(p.lastWorkedOn));
  const days = Number.isFinite(last) ? Math.max(0, (now.getTime() - last) / 86400000) : 90;
  const r = Math.max(0, 1 - days / 90);
  const tests = num(p.totalVerifications) ?? 0;
  const t = Math.min(Math.log10(1 + Math.max(0, tests)) / 2, 1);
  return h + 2 * s + r + 0.25 * t;
}

/** Nhiều trang API thành một danh sách: bỏ trùng giữa các trang, mã tốt nhất đứng trước (thứ tự này quyết định mã nào được thử giỏ). */
export function parseSimplycodesPages(pages: { url: string; body: unknown }[], opts: { now?: Date; maxAgeDays?: number } = {}, dropped: string[] = []): Candidate[] {
  const now = opts.now ?? new Date();
  const seen = new Set<string>();
  const all: { c: Candidate; q: number; i: number }[] = [];
  for (const pg of pages) {
    const promos = Array.isArray((pg.body as { promotions?: unknown })?.promotions) ? (pg.body as { promotions: ScPromo[] }).promotions : [];
    const quality = new Map<string, number>();
    for (const raw of promos) {
      const k = str(raw.code).toUpperCase() || `deal|${str(raw.title).toLowerCase()}`;
      if (!quality.has(k)) quality.set(k, scQuality(raw, now));
    }
    for (const c of parseSimplycodes(pg.body, pg.url, { ...opts, now }, dropped)) {
      const k = c.kind === "code" ? c.code!.toUpperCase() : `deal|${(c.evidence.quote.split(" — ")[0] ?? "").toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      all.push({ c, q: quality.get(k) ?? 0, i: all.length });
    }
  }
  return all.sort((a, b) => b.q - a.q || a.i - b.i).map(x => x.c);
}

export function parseSimplycodes(body: unknown, url: string, opts: { now?: Date; maxAgeDays?: number } = {}, dropped: string[] = []): Candidate[] {
  const now = opts.now ?? new Date();
  const maxAge = (opts.maxAgeDays ?? 90) * 86400 * 1000;
  const promos = (body as { promotions?: unknown })?.promotions;
  if (!Array.isArray(promos)) return [];
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const raw of promos as ScPromo[]) {
    const title = str(raw.title);
    const code = str(raw.code);
    const isCode = raw.isCode === true || (raw.isCode === undefined && Boolean(code));
    const health = str(raw.health).toLowerCase();
    if (health === "red") { dropped.push(`${code || title.slice(0, 40)} (health red)`); continue; }
    const last = Date.parse(str(raw.lastWorkedOn));
    if (Number.isFinite(last) && now.getTime() - last > maxAge) { dropped.push(`${code || title.slice(0, 40)} (last worked ${str(raw.lastWorkedOn).slice(0, 10)})`); continue; }
    if (isCode && (!CODE_TOKEN.test(code) || /^UNIQ-/i.test(code))) continue;
    const d = raw.promotionDetails ?? {};
    const conditions = [str(d.whatText), str(d.minorderText), str(d.restrictionsText)].filter(Boolean).join(" — ");
    const text = [title, conditions].filter(Boolean).join(" — ");
    const key = isCode ? code.toUpperCase() : `deal|${title.toLowerCase()}`;
    if (!title && !code) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    const minM = str(d.minorderText).match(/[$£€]\s?(\d+(?:\.\d{2})?)/) ?? text.match(/(?:orders?|purchases?|spend)\s+(?:of\s+|over\s+)?[$£€](\d+)/i);
    const endRaw = str(d.endDate) || str(d.expirationDate);
    const ends = /^\d{4}-\d{2}-\d{2}/.test(endRaw) ? endRaw.slice(0, 10) : null;
    const stats = [health && `health ${health}`, num(raw.successRate) !== null && `success ${num(raw.successRate)}`,
      num(raw.totalVerifications) !== null && `${num(raw.totalVerifications)} tests`, Number.isFinite(last) && `last worked ${str(raw.lastWorkedOn).slice(0, 10)}`]
      .filter(Boolean).join(", ");
    out.push({
      kind: isCode ? "code" : "deal", code: isCode ? code : null, ...discountOf(raw, text),
      min_order: minM ? Number(minM[1]) : null, product: null,
      first_order_only: /first (order|purchase)|new customers?/i.test(text), ends,
      target_url: null, source: "simplycodes", status: "hint_only",
      evidence: { url, quote: `${text}${isCode ? ` — code ${code}` : ""}${stats ? ` (${stats})` : ""}`.slice(0, 400), fetched_at: now.toISOString() },
    });
  }
  return out;
}

/** Đọc các trang top của một store, dừng khi meta.nextUrl rỗng, hết maxPages, hoặc cursor vượt 1000. */
export async function fetchSimplycodes(slug: string, fetcher: Fetcher, opts: { perPage?: number; maxPages?: number;
  sleep?: (ms: number) => Promise<void>; gapMs?: number } = {}): Promise<{ bodies: { url: string; body: unknown }[]; status?: number }> {
  const perPage = Math.min(100, opts.perPage ?? 50);
  const maxPages = opts.maxPages ?? 2;
  const bodies: { url: string; body: unknown }[] = [];
  for (let page = 0, cursor = 0; page < maxPages && cursor <= 1000; page++, cursor += perPage) {
    if (page > 0) await (opts.sleep ?? (ms => new Promise(r => setTimeout(r, ms))))(opts.gapMs ?? 5000);
    const url = simplycodesUrl(slug, cursor, perPage);
    const res = await fetcher(url, { accept: "application/json", headers: simplycodesHeaders() });
    if (!res.ok) { await res.body?.cancel().catch(() => undefined); return { bodies, status: res.status }; }
    const body = await res.json() as { meta?: { nextUrl?: unknown } };
    bodies.push({ url, body });
    if (!str(body?.meta?.nextUrl)) break;
  }
  return { bodies };
}
