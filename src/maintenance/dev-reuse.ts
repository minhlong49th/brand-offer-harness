import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import * as t from "../db/schema.js";
import type { Db } from "../db/store.js";
import { log as rootLog } from "../log.js";
import type { Fetcher } from "../pipeline/probe.js";
import type { BrandResult } from "../pipeline/run-brand.js";
import {
  brandOut, recheck, staticReasons, usableOffers, validOffers, writeReused,
  type BrandRowDb, type OfferRowDb,
} from "./reuse.js";

/**
 * Dùng lại dữ liệu dev ngay trong worker production (Long chọn 01/01/2027), thay cho 4 lần chạy `harness reuse`.
 *
 * 1. Chụp một lần: khi worker production khởi động có DEV_DATABASE_URL và bảng dev_reuse còn trống, worker đọc database dev
 *    một lần, phân loại từng brand (không gọi mạng) và ghi vào dev_reuse của production. Từ đó worker không đọc database dev
 *    nữa, nên có thể xóa DEV_DATABASE_URL; dữ liệu staging đổi sau này không lọt vào production.
 * 2. Dùng lại khi gặp: lần đầu production chạy một link còn "pending", worker kiểm lại offer dev (thử giỏ các mã, tải lại trang
 *    deal). Còn offer thì ghi brand và offer vào production và trả kết quả như một brand chạy xong, không chạy lại từ đầu.
 *    Hết offer hoặc lỗi thì chạy đầy đủ như brand mới. Mỗi link chỉ được xét một lần, nên các lần kiểm lại định kỳ sau này
 *    luôn chạy đầy đủ.
 * 3. Tự dừng: khi không còn dòng "pending" nào, worker thôi tra cứu bảng này.
 */

const TS_BRAND = ["lastRunAt"] as const;
const TS_OFFER = ["decidedAt", "firstSeenAt", "updatedAt"] as const;

const revive = <T extends Record<string, unknown>>(row: Record<string, unknown>, keys: readonly string[]): T => {
  const out: Record<string, unknown> = { ...row };
  for (const k of keys) if (typeof out[k] === "string") out[k] = new Date(out[k] as string);
  return out as T;
};

export interface SnapshotCounts { taken: boolean; dev_brands: number; pending: number; rerun: number; skipped: number; reasons: Record<string, number> }

/**
 * Chụp brand dev vào dev_reuse của production. Bảng đã có dữ liệu thì không làm gì (danh sách cố định từ lần chụp đầu).
 * Người gọi kiểm trước rằng dev và prod là hai database khác nhau (assertDifferentDbs).
 * Brand đã chạy ở production (có trong run_items) ghi "skipped"; brand thiếu hoặc sai ghi "rerun" với lý do; còn lại "pending".
 */
export async function snapshotDev(dev: Db, prod: Db, today = new Date().toISOString().slice(0, 10)): Promise<SnapshotCounts> {
  const n: SnapshotCounts = { taken: false, dev_brands: 0, pending: 0, rerun: 0, skipped: 0, reasons: {} };
  const [has] = await prod.select({ link: t.devReuse.link }).from(t.devReuse).limit(1);
  if (has) return n;
  const brands = await dev.select().from(t.brands).where(isNotNull(t.brands.lastRunAt)).orderBy(t.brands.domain);
  n.dev_brands = brands.length;
  const offers = brands.length ? await dev.select().from(t.offers).where(inArray(t.offers.domain, brands.map(b => b.domain))) : [];
  const by = new Map<string, OfferRowDb[]>();
  for (const o of offers) by.set(o.domain, [...(by.get(o.domain) ?? []), o]);
  const inProd = new Set((await prod.select({ link: t.runItems.link }).from(t.runItems)).map(r => r.link));

  const rows: (typeof t.devReuse.$inferInsert)[] = [];
  const seen = new Set<string>();
  for (const b of brands) {
    if (seen.has(b.affiliateLink)) continue;
    seen.add(b.affiliateLink);
    const usable = usableOffers(by.get(b.domain) ?? [], today);
    let reasons = staticReasons(b, usable);
    let kept = usable;
    if (!reasons.length) { kept = validOffers(b, usable).kept; if (!kept.length) reasons = ["csv_invalid"]; }
    const status = inProd.has(b.affiliateLink) ? "skipped" : reasons.length ? "rerun" : "pending";
    if (status === "skipped") reasons = ["already_in_prod"];
    n[status]++;
    for (const r of reasons) n.reasons[r] = (n.reasons[r] ?? 0) + 1;
    rows.push({ link: b.affiliateLink, domain: b.domain, brand: b as unknown as Record<string, unknown>,
      offers: (status === "pending" ? kept : []) as unknown as Record<string, unknown>[], status, reasons,
      decidedAt: status === "pending" ? null : new Date() });
  }
  for (let i = 0; i < rows.length; i += 50) await prod.insert(t.devReuse).values(rows.slice(i, i + 50)).onConflictDoNothing();
  n.taken = true;
  return n;
}

export async function devReuseStatus(db: Db): Promise<{ total: number; by_status: Record<string, number>; reasons: Record<string, number> }> {
  const rows = await db.select({ status: t.devReuse.status, reasons: t.devReuse.reasons }).from(t.devReuse);
  const by_status: Record<string, number> = {}, reasons: Record<string, number> = {};
  for (const r of rows) {
    by_status[r.status] = (by_status[r.status] ?? 0) + 1;
    for (const x of r.reasons ?? []) { const k = x.split(":")[0]!; reasons[k] = (reasons[k] ?? 0) + 1; }
  }
  return { total: rows.length, by_status, reasons };
}

export interface DevReuser {
  /** Kết quả dùng lại cho link này, hoặc null khi phải chạy đầy đủ (không có trong danh sách, đã xét, hoặc hết offer). */
  tryReuse(link: string, runId: string, slot?: <T>(fn: () => Promise<T>) => Promise<T>): Promise<BrandResult | null>;
  /** true khi không còn brand "pending": worker thôi tra cứu. */
  finished(): boolean;
}

export function makeDevReuser(db: Db, opts: { fetcher?: Fetcher; today?: () => string; log?: typeof rootLog } = {}): DevReuser {
  const log = opts.log ?? rootLog;
  let open: boolean | null = null;   // null: chưa đếm
  const left = async () => {
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(t.devReuse).where(inArray(t.devReuse.status, ["pending", "checking"]));
    return r?.n ?? 0;
  };
  const decide = async (link: string, set: Partial<typeof t.devReuse.$inferInsert>) => {
    await db.update(t.devReuse).set({ ...set, decidedAt: new Date() }).where(eq(t.devReuse.link, link));
    if (open && (await left()) === 0) {
      open = false;
      log.info("dev reuse finished: every dev brand has been handled, the worker stops looking them up");
    }
  };

  return {
    finished: () => open === false,
    async tryReuse(link, runId, slot) {
      if (open === null) open = (await left()) > 0;
      if (!open) return null;
      // Nhận link: "checking" còn lại từ lần thử trước bị gián đoạn cũng nhận lại (khóa domain trong worker chặn chạy trùng).
      const [row] = await db.update(t.devReuse).set({ status: "checking" })
        .where(and(eq(t.devReuse.link, link), inArray(t.devReuse.status, ["pending", "checking"]))).returning();
      if (!row) return null;
      const b = revive<BrandRowDb>(row.brand, TS_BRAND);
      const offers = (row.offers ?? []).map(o => revive<OfferRowDb>(o, TS_OFFER));
      const today = opts.today?.() ?? new Date().toISOString().slice(0, 10);
      let r: Awaited<ReturnType<typeof recheck>>;
      try {
        const go = () => recheck(b, usableOffers(offers, today), opts.fetcher);
        r = slot ? await slot(go) : await go();
      } catch (e) {
        await decide(link, { status: "rerun", reasons: [`recheck_error: ${String(e).slice(0, 120)}`] });
        log.warn({ link, e: String(e).slice(0, 200) }, "dev reuse recheck failed, running the brand in full");
        return null;
      }
      if (!r.kept.length) {
        await decide(link, { status: "rerun", reasons: ["recheck_none"], offersKept: 0 });
        log.info({ link, domain: b.domain }, "dev reuse: no dev offer still valid, running the brand in full");
        return null;
      }
      const review = [`reused from dev database (last dev run ${b.lastRunAt?.toISOString().slice(0, 10) ?? "?"}), rechecked ${today}`,
        ...r.dropped.map(d => `reuse dropped ${d.o.code ?? d.o.title}: ${d.result.status} (${d.result.detail.slice(0, 80)})`)];
      const res: BrandResult = { link, brand: brandOut(b), published: r.kept, held: [], review, costUsd: 0, llmCalls: 0 };
      await writeReused(db, b, res, r.keptRows);
      await decide(link, { status: "reused", runId, offersKept: r.kept.length });
      log.info({ link, domain: b.domain, kept: r.kept.length, of: offers.length }, "dev reuse: brand reused");
      return res;
    },
  };
}
