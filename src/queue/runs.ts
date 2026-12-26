import { createHash } from "node:crypto";
import { and, eq, inArray, lt, or, isNull, sql } from "drizzle-orm";
import { cfg } from "../config.js";
import * as t from "../db/schema.js";
import type { Db } from "../db/store.js";
import type { BrandResult } from "../pipeline/run-brand.js";
import { resolveLink } from "../pipeline/resolve-link.js";
import { writeOutputs } from "../run.js";

export const BRAND_QUEUE = "brand";
export interface BrandJob { runId: string; link: string }

/** Job id cố định theo run và link: thêm cùng một link hai lần trong một run không tạo hai job. */
export const jobId = (runId: string, link: string) => `${runId}__${createHash("sha1").update(link).digest("hex").slice(0, 16)}`;

/** Khóa chạy theo domain, để cùng một brand không chạy ở hai job cùng lúc kể cả khi ở hai run khác nhau. */
export function lockKey(link: string): string {
  try { const r = resolveLink(link); return `harness:lock:${"domain" in r ? r.domain : link}`; } catch { return `harness:lock:${link}`; }
}

/** Tạo run và các dòng run_items; link trùng trong cùng yêu cầu bị gộp. */
export async function createRun(db: Db, links: string[], source: string): Promise<{ runId: string; links: string[] }> {
  const uniq = [...new Set(links.map(l => l.trim()).filter(Boolean))];
  const runId = `run-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.random().toString(36).slice(2, 7)}`;
  await db.insert(t.runs).values({ id: runId, inputCount: uniq.length, source });
  if (uniq.length) await db.insert(t.runItems).values(uniq.map(link => ({ runId, link })));
  return { runId, links: uniq };
}

export async function runSummary(db: Db, runId: string) {
  const [run] = await db.select().from(t.runs).where(eq(t.runs.id, runId));
  if (!run) return null;
  const items = await db.select().from(t.runItems).where(eq(t.runItems.runId, runId));
  const count = (s: string) => items.filter(i => i.status === s).length;
  return {
    run_id: run.id, status: run.status, source: run.source, started_at: run.startedAt, finished_at: run.finishedAt,
    total: items.length, queued: count("queued"), running: count("running"), done: count("done"), failed: count("failed"),
    needs_review: items.filter(i => i.needsReview).length, published_offers: items.reduce((a, i) => a + i.published, 0),
    cost_usd: +items.reduce((a, i) => a + Number(i.costUsd), 0).toFixed(4),
    failures: items.filter(i => i.status === "failed").map(i => ({ link: i.link, error: i.error })),
  };
}

export async function markRunning(db: Db, j: BrandJob, attempt: number) {
  await db.update(t.runItems).set({ status: "running", attempts: attempt }).where(and(eq(t.runItems.runId, j.runId), eq(t.runItems.link, j.link)));
}

export async function markDone(db: Db, j: BrandJob, r: BrandResult) {
  const needsReview = r.review.length > 0 || r.held.length > 0 || !r.brand;
  await db.update(t.runItems).set({ status: "done", published: r.published.length, needsReview, costUsd: r.costUsd.toFixed(6),
    result: r as unknown as Record<string, unknown>, error: null, finishedAt: new Date() })
    .where(and(eq(t.runItems.runId, j.runId), eq(t.runItems.link, j.link)));
}

export async function markFailed(db: Db, j: BrandJob, error: string) {
  await db.update(t.runItems).set({ status: "failed", error: error.slice(0, 500), finishedAt: new Date() })
    .where(and(eq(t.runItems.runId, j.runId), eq(t.runItems.link, j.link)));
}

/**
 * Khi mọi link của run đã xong hoặc lỗi: ghi file vào out/<run_id>/ và đặt trạng thái run. Chỉ một worker làm việc này,
 * nhờ câu UPDATE có điều kiện status = 'running'.
 */
export async function finalizeIfDone(db: Db, runId: string): Promise<boolean> {
  const left = await db.select({ n: sql<number>`count(*)::int` }).from(t.runItems)
    .where(and(eq(t.runItems.runId, runId), inArray(t.runItems.status, ["queued", "running"])));
  if ((left[0]?.n ?? 0) > 0) return false;
  const items = await db.select().from(t.runItems).where(eq(t.runItems.runId, runId));
  const cost = items.reduce((a, i) => a + Number(i.costUsd), 0);
  const status = items.length && items.every(i => i.status === "failed") ? "failed" : "done";
  const claimed = await db.update(t.runs).set({ status, costUsd: cost.toFixed(4), finishedAt: new Date() })
    .where(and(eq(t.runs.id, runId), eq(t.runs.status, "running"))).returning({ id: t.runs.id });
  if (!claimed.length) return false;
  const results = items.filter(i => i.result).map(i => i.result as unknown as BrandResult);
  writeOutputs(results, `${cfg().queue.out_dir}/${runId}`);
  return true;
}

/**
 * Link cần chạy: brand có last_run_at cũ hơn recheck_days, và link Long mới thêm vào brand_inputs (đang bật) chưa chạy lần nào.
 */
export async function dueLinks(db: Db, now = new Date()): Promise<string[]> {
  const before = new Date(now.getTime() - cfg().recheck_days * 86400_000);
  const stale = await db.select({ link: t.brands.affiliateLink }).from(t.brands)
    .where(or(isNull(t.brands.lastRunAt), lt(t.brands.lastRunAt, before)));
  const known = new Set((await db.select({ link: t.brands.affiliateLink }).from(t.brands)).map(r => r.link));
  const inputs = await db.select().from(t.brandInputs).where(eq(t.brandInputs.enabled, true));
  const disabled = new Set((await db.select().from(t.brandInputs).where(eq(t.brandInputs.enabled, false))).map(r => r.affiliateLink));
  return [...new Set([...inputs.filter(i => !known.has(i.affiliateLink)).map(i => i.affiliateLink), ...stale.map(s => s.link).filter(l => !disabled.has(l))])];
}
