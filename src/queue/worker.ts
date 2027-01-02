import { DelayedError, Queue, Worker, type Job, type ConnectionOptions } from "bullmq";
import { cfg } from "../config.js";
import type { BrowserDriver } from "../browser/driver.js";
import type { CallSink } from "../llm/gateway.js";
import { log } from "../log.js";
import type { Store } from "../db/store.js";
import type { Db } from "../db/store.js";
import { runBrand as realRunBrand, type BrandResult } from "../pipeline/run-brand.js";
import type { DevReuser } from "../maintenance/dev-reuse.js";
import type { ResearchDeps } from "../pipeline/research.js";
import { and, eq, inArray, lt } from "drizzle-orm";
import * as t from "../db/schema.js";
import { BRAND_QUEUE, finalizeIfDone, jobId, lockKey, markDone, markFailed, markRunning, type BrandJob } from "./runs.js";

const safeDecode = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };

/**
 * Đọc REDIS_URL kể cả khi mật khẩu có ký tự mà URL chuẩn không nhận (#, /, ?, khoảng trắng...), khi thiếu redis://,
 * hoặc khi giá trị bị bọc trong dấu nháy. Báo lỗi rõ ràng (không in mật khẩu) nếu vẫn không đọc được.
 */
export function parseRedisUrl(raw: string): { host: string; port: number; username?: string; password?: string; db?: number; tls?: boolean } {
  let v = raw.trim().replace(/^['"]|['"]$/g, "").trim();
  if (!v) throw new Error("REDIS_URL trống");
  let tls = false;
  const m = /^(rediss?):\/\//i.exec(v);
  if (m) { tls = m[1]!.toLowerCase() === "rediss"; v = v.slice(m[0].length); }
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) throw new Error("REDIS_URL phải bắt đầu bằng redis:// hoặc rediss://");
  const at = v.lastIndexOf("@");
  const auth = at >= 0 ? v.slice(0, at) : "";
  const rest = at >= 0 ? v.slice(at + 1) : v;
  const hm = /^([^:/?#\s]+)(?::(\d+))?(?:\/(\d*))?\/?(?:\?.*)?$/.exec(rest);
  if (!hm) throw new Error(`REDIS_URL không đọc được phần host (sau dấu @): "${rest.slice(0, 80)}"`);
  const out: ReturnType<typeof parseRedisUrl> = { host: hm[1]!, port: Number(hm[2] || 6379) };
  if (hm[3]) out.db = Number(hm[3]);
  if (auth) {
    const c = auth.indexOf(":");
    const user = c >= 0 ? auth.slice(0, c) : "";
    const pass = c >= 0 ? auth.slice(c + 1) : auth;
    if (user) out.username = safeDecode(user);
    if (pass) out.password = safeDecode(pass);
  }
  if (tls) out.tls = true;
  return out;
}

export function redisConnection(url = process.env.REDIS_URL ?? "redis://localhost:6379"): ConnectionOptions {
  const p = parseRedisUrl(url);
  return { host: p.host, port: p.port, ...(p.password ? { password: p.password } : {}), ...(p.username ? { username: p.username } : {}),
    ...(p.db !== undefined ? { db: p.db } : {}), ...(p.tls ? { tls: {} } : {}), maxRetriesPerRequest: null };
}

export function brandQueue(connection: ConnectionOptions) {
  return new Queue<BrandJob>(BRAND_QUEUE, { connection });
}

/** Giới hạn số brand đang thử giỏ cùng lúc trong một worker (verify_concurrency). */
export function slots(n: number) {
  let busy = 0;
  const wait: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (busy >= n) await new Promise<void>(r => wait.push(r));
    busy++;
    try { return await fn(); } finally { busy--; wait.shift()?.(); }
  };
}

export interface WorkerDeps {
  db: Db; store: Store; sink?: CallSink; driver?: BrowserDriver;
  runBrand?: (link: string, deps: ResearchDeps) => Promise<BrandResult>;
  /** Dùng lại brand dev ở lần đầu production gặp link (dev_reuse); null thì chạy đầy đủ. */
  devReuse?: DevReuser;
  workerOpts?: { stalledInterval?: number; lockDuration?: number; backoffMs?: number; sweepMs?: number };
}

/**
 * Job không còn được thử lại: hết số lần thử, hoặc BullMQ bỏ job vì stalled quá maxStalledCount (khi đó attemptsMade
 * có thể còn nhỏ hơn attempts, và nếu không ghi failed thì run_item kẹt ở running, run không bao giờ xuất file).
 */
export function isFinalFailure(job: Pick<Job, "attemptsMade" | "opts">, err: unknown): boolean {
  if (job.attemptsMade >= (job.opts.attempts ?? 1)) return true;
  return /stalled more than allowable limit/i.test(String((err as { message?: unknown })?.message ?? err));
}

/**
 * Job bị BullMQ bỏ vì stalled quá maxStalledCount được chuyển sang failed bằng script trong Redis, không qua sự kiện "failed"
 * của worker, nên run_item kẹt ở running và run không bao giờ xuất file. Quét định kỳ: dòng queued hay running của run đã bắt
 * đầu hơn minAgeMs mà job tương ứng đã failed, completed hoặc không còn trong hàng thì ghi failed và chốt run.
 */
export async function sweepStuck(db: Db, q: Pick<Queue<BrandJob>, "getJobState">, now = Date.now(), minAgeMs = 15 * 60_000): Promise<number> {
  const rows = await db.select({ runId: t.runItems.runId, link: t.runItems.link }).from(t.runItems)
    .innerJoin(t.runs, eq(t.runs.id, t.runItems.runId))
    .where(and(eq(t.runs.status, "running"), inArray(t.runItems.status, ["queued", "running"]), lt(t.runs.startedAt, new Date(now - minAgeMs))));
  const runIds = new Set<string>();
  for (const r of rows) {
    const state = await q.getJobState(jobId(r.runId, r.link));
    if (state !== "failed" && state !== "completed" && state !== "unknown") continue;
    await markFailed(db, r, state === "failed" ? "job failed in the queue (stalled or killed)" : `job ${state} in the queue but its result was not saved`);
    runIds.add(r.runId);
  }
  for (const id of runIds) await finalizeIfDone(db, id);
  return rows.length ? runIds.size : 0;
}

/**
 * Worker cho hàng brand. Mỗi job là một link. Job bị gián đoạn (worker tắt giữa chừng) được BullMQ đưa lại hàng đợi;
 * khóa theo domain trong Redis chặn một brand chạy ở hai nơi cùng lúc.
 */
export function startBrandWorker(connection: ConnectionOptions, d: WorkerDeps) {
  const c = cfg();
  const run = d.runBrand ?? realRunBrand;
  const verifySlot = slots(c.queue.verify_concurrency);
  const worker = new Worker<BrandJob>(BRAND_QUEUE, async (job: Job<BrandJob>, workerToken?: string) => {
    const { runId, link } = job.data;
    const redis = await worker.client;
    const key = lockKey(link);
    const token = job.id ?? "x";
    // Khóa sống lâu hơn một brand chạy lâu nhất; job khác của cùng domain đợi rồi thử lại.
    const got = await (redis as unknown as { set(...a: unknown[]): Promise<string | null> }).set(key, token, "PX", 15 * 60_000, "NX");
    if (!got && (await redis.get(key)) !== token) {
      // Cùng brand đang chạy ở job khác: hoãn 1 phút, không tính là một lần thử.
      await job.moveToDelayed(Date.now() + 60_000, workerToken);
      throw new DelayedError();
    }
    try {
      await markRunning(d.db, job.data, job.attemptsMade + 1);
      // Lỗi khi tra dev_reuse không được làm hỏng brand: chạy đầy đủ như thường.
      const reused = d.devReuse ? await d.devReuse.tryReuse(link, runId, verifySlot).catch(e => {
        log.warn({ link, e: String(e).slice(0, 200) }, "dev reuse lookup failed, running the brand in full"); return null; }) : null;
      const r = reused ?? await run(link, { store: d.store, runId, ...(d.sink ? { sink: d.sink } : {}), ...(d.driver ? { driver: d.driver } : {}), verifySlot });
      await markDone(d.db, job.data, r);
      return { published: r.published.length };
    } finally {
      if ((await redis.get(key)) === token) await redis.del(key);
    }
  }, {
    connection, concurrency: c.queue.brand_concurrency,
    stalledInterval: d.workerOpts?.stalledInterval ?? 30_000, lockDuration: d.workerOpts?.lockDuration ?? 120_000, maxStalledCount: 2,
  });
  // Quét job kẹt mỗi 5 phút (sweepStuck); dừng khi worker đóng.
  const sweepQueue = brandQueue(connection);
  const sweep = setInterval(() => {
    sweepStuck(d.db, sweepQueue).catch(e => log.error({ e: String(e).slice(0, 200) }, "sweep failed"));
  }, d.workerOpts?.sweepMs ?? 5 * 60_000);
  sweep.unref();
  worker.on("closing", () => { clearInterval(sweep); void sweepQueue.close().catch(() => undefined); });
  worker.on("completed", async job => { await finalizeIfDone(d.db, job.data.runId).catch(e => log.error({ e: String(e) }, "finalize failed")); });
  worker.on("failed", async (job, err) => {
    if (!job) return;
    try {
      if (isFinalFailure(job, err)) {
        await markFailed(d.db, job.data, String(err));
        await finalizeIfDone(d.db, job.data.runId);
      }
    } catch (e) {
      // Handler async không được ném lỗi: unhandledRejection làm cả worker thoát (cli.ts).
      log.error({ link: job.data.link, e: String(e).slice(0, 200) }, "could not record failed job");
    }
    log.warn({ link: job.data.link, attempt: job.attemptsMade, err: String(err).slice(0, 200) }, "brand job failed");
  });
  return worker;
}

/** Đưa các link của một run vào hàng, mỗi link một job với số lần thử lại và backoff theo harness.yaml. */
export async function enqueueRun(q: Queue<BrandJob>, runId: string, links: string[], backoffMs = cfg().queue.backoff_min * 60_000) {
  const { jobId } = await import("./runs.js");
  await q.addBulk(links.map(link => ({ name: "brand", data: { runId, link },
    opts: { jobId: jobId(runId, link), attempts: cfg().queue.attempts, backoff: { type: "fixed", delay: backoffMs },
      removeOnComplete: { age: 7 * 86400 }, removeOnFail: { age: 30 * 86400 } } })));
}
