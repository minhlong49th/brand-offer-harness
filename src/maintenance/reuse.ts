import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { cfg } from "../config.js";
import * as t from "../db/schema.js";
import type { Db } from "../db/store.js";
import { LABEL, toRows, type BrandOut } from "../export/csv.js";
import { allowedCategories } from "../pipeline/categories.js";
import type { Fetcher } from "../pipeline/probe.js";
import type { BrandResult } from "../pipeline/run-brand.js";
import { checkAbout } from "../pipeline/validate.js";
import { createRun, finalizeIfDone, markDone } from "../queue/runs.js";
import type { Offer } from "../schema.js";
import type { ListedOffer } from "../verify-list/read.js";
import { verifyList, type ListResult } from "../verify-list/verify.js";

/**
 * Dùng lại dữ liệu của database dev (lô 1–8, tháng 12/2026) cho database production mới, thay vì chạy lại từ đầu
 * (Long chọn 01/01/2027). Brand đủ thông tin và còn offer dùng được sau khi kiểm lại thì được ghi vào database production
 * và thành một run có offers.csv như lô thường, để Hermes gửi đi bằng --adopt-run. Brand thiếu hoặc sai thì để Hermes chạy lại.
 * Không chép pages và candidates: lần chạy sau của production trích offer bằng code hiện tại.
 */

export type BrandRowDb = typeof t.brands.$inferSelect;
export type OfferRowDb = typeof t.offers.$inferSelect;

export interface DbIdentity { db: string; addr: string | null; port: number | null }

export async function dbIdentity(db: Db): Promise<DbIdentity> {
  const r = await db.execute(sql`SELECT current_database() AS db, inet_server_addr()::text AS addr, inet_server_port() AS port`);
  const row = ((r as unknown as { rows?: unknown[] }).rows ?? (r as unknown as unknown[]))[0] as { db: string; addr: string | null; port: number | null };
  return { db: row.db, addr: row.addr ?? null, port: row.port === null || row.port === undefined ? null : Number(row.port) };
}

/** Dừng khi nguồn và đích là cùng một database: lệnh này chỉ chép từ dev sang production. */
export async function assertDifferentDbs(dev: Db, prod: Db): Promise<{ dev: DbIdentity; prod: DbIdentity }> {
  const [a, b] = await Promise.all([dbIdentity(dev), dbIdentity(prod)]);
  if (a.db === b.db && a.addr === b.addr && a.port === b.port)
    throw new Error(`nguồn và đích cùng là database "${a.db}": đặt --from (hoặc DEV_DATABASE_URL) là database dev, DATABASE_URL là database production`);
  return { dev: a, prod: b };
}

// ------------------------------------------------------------------ seed

export interface SeedCounts { exclusive_codes: number; brand_inputs: number; threshold_history: number; reviewed_brands: number; decided_offers: number }

/**
 * Chép sang production những gì Long tự nhập hoặc tự duyệt: mã riêng, brand_inputs, ngưỡng đang dùng, brand đã duyệt
 * (reviewed, giữ last_run_at để giá trị duyệt được áp ở lần chạy sau) và offer có quyết định approve hoặc reject.
 * Chạy lại nhiều lần không tạo trùng.
 */
export async function seedProd(dev: Db, prod: Db): Promise<SeedCounts> {
  const n = { exclusive_codes: 0, brand_inputs: 0, threshold_history: 0, reviewed_brands: 0, decided_offers: 0 };
  for (const { id: _id, ...r } of await dev.select().from(t.exclusiveCodes)) {
    const got = await prod.insert(t.exclusiveCodes).values(r).onConflictDoNothing().returning({ id: t.exclusiveCodes.id });
    n.exclusive_codes += got.length;
  }
  for (const { id: _id, ...r } of await dev.select().from(t.brandInputs)) {
    const got = await prod.insert(t.brandInputs).values(r).onConflictDoNothing().returning({ id: t.brandInputs.id });
    n.brand_inputs += got.length;
  }
  const [hasTh] = await prod.select({ id: t.thresholdHistory.id }).from(t.thresholdHistory).limit(1);
  const [lastTh] = await dev.select().from(t.thresholdHistory).orderBy(desc(t.thresholdHistory.id)).limit(1);
  if (!hasTh && lastTh) {
    await prod.insert(t.thresholdHistory).values({ oldThreshold: null, threshold: lastTh.threshold, scoring: lastTh.scoring,
      reason: "copied from dev database when production started", decidedBy: lastTh.decidedBy });
    n.threshold_history = 1;
  }
  for (const r of await dev.select().from(t.brands).where(eq(t.brands.reviewed, true))) {
    const got = await prod.insert(t.brands).values(r).onConflictDoNothing().returning({ d: t.brands.domain });
    n.reviewed_brands += got.length;
  }
  for (const { id: _id, ...r } of await dev.select().from(t.offers).where(isNotNull(t.offers.decision))) {
    const got = await prod.insert(t.offers).values(r).onConflictDoNothing().returning({ id: t.offers.id });
    n.decided_offers += got.length;
  }
  return n;
}

// ------------------------------------------------------------------ phân loại

const MARKETS = new Set(["US", "UK", "CA", "AU", "DE", "EU"]);

/** Offer của brand có thể dùng lại: đang active và đăng, không bị reject, chưa hết hạn; deal chỉ khi thấy trên chính site brand. */
export function usableOffers(offers: OfferRowDb[], today: string): OfferRowDb[] {
  return offers.filter(o => o.active && o.published && o.decision !== "reject" && !(o.ends && o.ends < today)
    && (o.kind === "code" || o.source === "exclusive" || (o.source === "brand_site" && o.status === "brand_display")));
}

/** Lý do brand phải chạy lại, xét trên dữ liệu đã lưu (không gọi mạng). Rỗng là qua bước này. */
export function staticReasons(b: BrandRowDb, usable: OfferRowDb[]): string[] {
  const r: string[] = [];
  if (!b.market || !MARKETS.has(b.market)) r.push("market_missing");
  if (b.brandType !== "dtc" && b.brandType !== "saas") r.push("brand_type_missing");
  const cats = b.categories ?? [];
  if (cats.length !== 1 || ((b.brandType === "dtc" || b.brandType === "saas") && !allowedCategories(b.brandType).includes(cats[0]!))) r.push("category_invalid");
  if (!b.logo) r.push("logo_missing");
  if (!b.about) r.push("about_missing");
  else if (!b.reviewed && checkAbout(b.about, b.brand).length) r.push("about_rules");
  if ((b.reviewReasons ?? []).includes("home_blocked")) r.push("home_blocked");
  if (!usable.length) r.push("no_offers");
  return r;
}

const toOffer = (o: OfferRowDb): Offer => ({
  kind: o.kind as Offer["kind"], code: o.code, discount_type: o.discountType as Offer["discount_type"], value: o.value, min_order: o.minOrder,
  product: o.product, first_order_only: o.firstOrderOnly, ends: o.ends, target_url: o.targetUrl, source: o.source as Offer["source"],
  evidence: o.evidence, status: o.status as Offer["status"], title: o.title, exclusive: o.exclusive, score: o.score,
});

export const brandOut = (b: BrandRowDb): BrandOut => ({
  brand: b.brand, market: b.market!, brand_type: b.brandType!, categories: (b.categories ?? []).slice(0, 1), domain: b.domain,
  affiliate_link: b.affiliateLink, logo: b.logo, about: b.about, existing: true, home: `https://${b.domain}/`,
});

/** Bỏ offer có dòng CSV không qua kiểm tra của importer theo luật hiện tại. */
export function validOffers(b: BrandRowDb, offers: OfferRowDb[]): { kept: OfferRowDb[]; dropped: { o: OfferRowDb; issues: string[] }[] } {
  const kept: OfferRowDb[] = [], dropped: { o: OfferRowDb; issues: string[] }[] = [];
  for (const o of offers) {
    const { errors } = toRows([{ brand: brandOut(b), offers: [toOffer(o)] }]);
    if (errors.length) dropped.push({ o, issues: errors[0]!.issues }); else kept.push(o);
  }
  return { kept, dropped };
}

/** Kiểm lại: code thử trong giỏ, deal tải lại trang. Mã riêng của Long giữ nguyên (không thử giỏ, luật 26/12/2026). */
export async function recheck(b: BrandRowDb, offers: OfferRowDb[], fetcher?: Fetcher):
  Promise<{ kept: Offer[]; keptRows: OfferRowDb[]; dropped: { o: OfferRowDb; result: ListResult }[] }> {
  const mine = offers.filter(o => o.source === "exclusive");
  const test = offers.filter(o => o.source !== "exclusive");
  const listed: ListedOffer[] = test.map((o, i) => ({
    row: i + 2, domain: b.domain, market: b.market, kind: o.kind as "code" | "deal", code: o.code, target_url: o.targetUrl,
    discount_type: LABEL[o.discountType as Offer["discount_type"]] ?? o.discountType, value: o.value, min_order: o.minOrder,
    product: o.product, title: o.title, ends: o.ends, cells: [],
  }));
  const results = listed.length ? await verifyList(listed, fetcher ? { fetcher } : {}) : [];
  const byRow = new Map(results.map(r => [r.row, r] as const));
  const kept: Offer[] = mine.map(toOffer);
  const keptRows: OfferRowDb[] = [...mine];
  const dropped: { o: OfferRowDb; result: ListResult }[] = [];
  test.forEach((o, i) => {
    const r = byRow.get(i + 2) ?? { row: i + 2, status: "error" as const, detail: "no result" };
    if (r.status !== "valid") { dropped.push({ o, result: r }); return; }
    const off = toOffer(o);
    keptRows.push(o);
    kept.push(o.kind === "code"
      ? { ...off, status: "cart_ok", evidence: { ...off.evidence, fetched_at: new Date().toISOString() } }
      : { ...off, evidence: { ...off.evidence, fetched_at: new Date().toISOString() } });
  });
  return { kept, keptRows, dropped };
}

/** Ghi brand dev và các offer còn dùng được (đã kiểm lại) vào production. res.published và keptRows cùng thứ tự. */
export async function writeReused(prod: Db, b: BrandRowDb, res: BrandResult, keptRows: OfferRowDb[]): Promise<void> {
  const { domain: _d, ...rest } = b;
  await prod.insert(t.brands).values({ ...b, lastRunAt: new Date(), notes: res.review })
    .onConflictDoUpdate({ target: t.brands.domain, set: { ...rest, lastRunAt: new Date(), notes: res.review } });
  for (const [i, o] of res.published.entries()) {
    const src = keptRows[i];
    if (!src) continue;
    const { id: _id, ...row } = src;
    await prod.insert(t.offers).values({ ...row, status: o.status, evidence: o.evidence, active: true, published: true,
      needsReview: false, reviewReasons: [], updatedAt: new Date() }).onConflictDoNothing();
  }
}

// ------------------------------------------------------------------ chạy

export interface ReuseDecision { domain: string; link: string; decision: "reuse" | "rerun"; reasons: string[]; offers?: number; run_id?: string; at: string }
interface ReuseState { decided: Record<string, ReuseDecision> }

export interface ReuseOpts {
  dryRun?: boolean; batch?: number; today?: string; fetcher?: Fetcher; stateDir?: string; concurrency?: number;
  log?: (s: string) => void;
}

export interface ReuseSummary {
  dev_brands: number; already_in_prod: number; decided_before: number; static_rerun: number; checked: number; reused: number;
  rerun_after_recheck: number; left: number; run_id: string | null; reasons: Record<string, number>; plan: string; dry_run: boolean;
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]!); }));
}

/**
 * Một lần gọi: phân loại mọi brand dev chưa có ở production, kiểm lại tối đa `batch` brand qua được bước phân loại, ghi brand
 * và offer còn dùng được vào production và tạo một run (source "reuse") có offers.csv. Gọi lại để làm tiếp phần còn lại;
 * brand đã quyết định được nhớ trong <out_dir>/reuse/state.json. dryRun: chỉ phân loại, không gọi mạng, không ghi DB.
 */
export async function reuseDev(dev: Db, prod: Db, opts: ReuseOpts = {}): Promise<ReuseSummary> {
  const log = opts.log ?? (() => {});
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const batch = opts.batch ?? 50;
  const dir = opts.stateDir ?? `${cfg().queue.out_dir}/reuse`;
  mkdirSync(dir, { recursive: true });
  const statePath = `${dir}/state.json`;
  const state: ReuseState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { decided: {} };
  const save = () => { if (!opts.dryRun) writeFileSync(statePath, JSON.stringify(state, null, 2)); };

  const [auto] = await prod.select({ link: t.devReuse.link }).from(t.devReuse).limit(1);
  if (auto) throw new Error("production đang dùng lại dữ liệu dev tự động trong worker (bảng dev_reuse đã có dữ liệu): xem pnpm -s harness dev-reuse status, không chạy reuse nữa");
  const brands = await dev.select().from(t.brands).where(isNotNull(t.brands.lastRunAt)).orderBy(t.brands.domain);
  const inProd = new Set((await prod.select({ link: t.runItems.link }).from(t.runItems)).map(r => r.link));
  const devOffers = brands.length ? await dev.select().from(t.offers).where(inArray(t.offers.domain, brands.map(b => b.domain))) : [];
  const offersBy = new Map<string, OfferRowDb[]>();
  for (const o of devOffers) offersBy.set(o.domain, [...(offersBy.get(o.domain) ?? []), o]);

  const s: ReuseSummary = { dev_brands: brands.length, already_in_prod: 0, decided_before: 0, static_rerun: 0, checked: 0, reused: 0,
    rerun_after_recheck: 0, left: 0, run_id: null, reasons: {}, plan: "", dry_run: Boolean(opts.dryRun) };
  const count = (rs: string[]) => { for (const r of rs) s.reasons[r] = (s.reasons[r] ?? 0) + 1; };
  const decide = (d: Omit<ReuseDecision, "at">) => { state.decided[d.domain] = { ...d, at: new Date().toISOString() }; };

  const toCheck: { b: BrandRowDb; offers: OfferRowDb[] }[] = [];
  const planLines: string[] = [];
  for (const b of brands) {
    if (inProd.has(b.affiliateLink)) { s.already_in_prod++; continue; }
    if (state.decided[b.domain]) { s.decided_before++; continue; }
    const usable = usableOffers(offersBy.get(b.domain) ?? [], today);
    let reasons = staticReasons(b, usable);
    let kept = usable;
    if (!reasons.length) {
      const v = validOffers(b, usable);
      kept = v.kept;
      if (!kept.length) reasons = ["csv_invalid"];
    }
    if (reasons.length) {
      s.static_rerun++; count(reasons);
      decide({ domain: b.domain, link: b.affiliateLink, decision: "rerun", reasons });
      planLines.push(`| ${b.domain} | chạy lại | ${reasons.join(", ")} |`);
      continue;
    }
    if (toCheck.length < batch) toCheck.push({ b, offers: kept });
    else s.left++;
    planLines.push(`| ${b.domain} | ${opts.dryRun ? "dùng lại nếu kiểm lại còn offer" : toCheck.at(-1)?.b === b ? "kiểm lại lần này" : "để lần sau"} | ${kept.length} offer |`);
  }
  save();

  const results: BrandResult[] = [];
  const keptRowsBy = new Map<string, OfferRowDb[]>();
  if (!opts.dryRun && toCheck.length) {
    await pool(toCheck, opts.concurrency ?? 2, async ({ b, offers }) => {
      const r = await recheck(b, offers, opts.fetcher).catch(e => ({ kept: [] as Offer[], keptRows: [] as OfferRowDb[], dropped: [], error: String(e) }));
      s.checked++;
      if (!r.kept.length) {
        const why = ["recheck_none", ...("error" in r ? [`error: ${String((r as { error: string }).error).slice(0, 80)}`] : [])];
        s.rerun_after_recheck++; count(["recheck_none"]);
        decide({ domain: b.domain, link: b.affiliateLink, decision: "rerun", reasons: why });
        log(`[reuse] ${b.domain}: 0/${offers.length} offers still valid, rerun`);
        return;
      }
      const review = [`reused from dev database (last dev run ${b.lastRunAt?.toISOString().slice(0, 10)}), rechecked ${today}`,
        ...r.dropped.map(d => `reuse dropped ${d.o.code ?? d.o.title}: ${d.result.status} (${d.result.detail.slice(0, 80)})`)];
      keptRowsBy.set(b.domain, r.keptRows);
      results.push({ link: b.affiliateLink, brand: brandOut(b), published: r.kept, held: [], review, costUsd: 0, llmCalls: 0 });
      log(`[reuse] ${b.domain}: ${r.kept.length}/${offers.length} offers kept`);
    });

    if (results.length) {
      const devByDomain = new Map(toCheck.map(x => [x.b.domain, x.b] as const));
      for (const res of results) {
        const b = devByDomain.get(res.brand!.domain)!;
        await writeReused(prod, b, res, keptRowsBy.get(b.domain) ?? []);
      }
      const { runId } = await createRun(prod, results.map(r => r.link), "reuse");
      for (const r of results) await markDone(prod, { runId, link: r.link }, r);
      await finalizeIfDone(prod, runId);
      s.run_id = runId;
      for (const r of results) decide({ domain: r.brand!.domain, link: r.link, decision: "reuse", reasons: [], offers: r.published.length, run_id: runId });
    }
    s.reused = results.length;
    save();
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  s.plan = `${dir}/plan-${stamp}.md`;
  const reasonRows = Object.entries(s.reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`);
  writeFileSync(s.plan, [`# Dùng lại dữ liệu dev ${opts.dryRun ? "(chạy thử)" : ""}`, "",
    `${s.dev_brands} brand trong database dev, ${s.already_in_prod} đã có ở production, ${s.decided_before} đã quyết định từ lần trước.`,
    `Lần này: ${s.static_rerun} brand cần chạy lại ngay từ bước phân loại, ${s.checked} brand được kiểm lại, ${s.reused} brand dùng lại` +
    `${s.run_id ? ` (run ${s.run_id})` : ""}, ${s.rerun_after_recheck} brand hết offer sau khi kiểm lại, ${s.left} brand để lần sau.`, "",
    "| Lý do chạy lại | Brand |", "|---|---|", ...reasonRows, "", "| Domain | Quyết định | Ghi chú |", "|---|---|---|", ...planLines, ""].join("\n"));
  const rerun = Object.values(state.decided).filter(d => d.decision === "rerun").map(d => d.link);
  if (!opts.dryRun) writeFileSync(`${dir}/rerun-links.txt`, rerun.join("\n") + (rerun.length ? "\n" : ""));
  return s;
}
