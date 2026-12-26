import { DelayedError, Queue, Worker, type Job, type ConnectionOptions } from "bullmq";
import { cfg } from "../config.js";
import type { BrowserDriver } from "../browser/driver.js";
import type { CallSink } from "../llm/gateway.js";
import { log } from "../log.js";
import type { Store } from "../db/store.js";
import type { Db } from "../db/store.js";
import { runBrand as realRunBrand, type BrandResult } from "../pipeline/run-brand.js";
import type { ResearchDeps } from "../pipeline/research.js";
import { BRAND_QUEUE, finalizeIfDone, lockKey, markDone, markFailed, markRunning, type BrandJob } from "./runs.js";

export function redisConnection(url = process.env.REDIS_URL ?? "redis://localhost:6379"): ConnectionOptions {
  const u = new URL(url);
  return { host: u.hostname, port: Number(u.port || 6379), ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}), ...(u.pathname.length > 1 ? { db: Number(u.pathname.slice(1)) } : {}),
    maxRetriesPerRequest: null };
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
  workerOpts?: { stalledInterval?: number; lockDuration?: number; backoffMs?: number };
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
      const r = await run(link, { store: d.store, runId, ...(d.sink ? { sink: d.sink } : {}), ...(d.driver ? { driver: d.driver } : {}), verifySlot });
      await markDone(d.db, job.data, r);
      return { published: r.published.length };
    } finally {
      if ((await redis.get(key)) === token) await redis.del(key);
    }
  }, {
    connection, concurrency: c.queue.brand_concurrency,
    stalledInterval: d.workerOpts?.stalledInterval ?? 30_000, lockDuration: d.workerOpts?.lockDuration ?? 120_000, maxStalledCount: 2,
  });
  worker.on("completed", async job => { await finalizeIfDone(d.db, job.data.runId).catch(e => log.error({ e: String(e) }, "finalize failed")); });
  worker.on("failed", async (job, err) => {
    if (!job) return;
    if (job.attemptsMade >= (job.opts.attempts ?? 1)) {
      await markFailed(d.db, job.data, String(err));
      await finalizeIfDone(d.db, job.data.runId).catch(() => undefined);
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
