import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeApi } from "../src/api.js";
import { _resetConfig, cfg } from "../src/config.js";
import * as t from "../src/db/schema.js";
import { pgStore } from "../src/db/store.js";
import type { BrandResult } from "../src/pipeline/run-brand.js";
import { dueLinks } from "../src/queue/runs.js";
import { brandQueue, enqueueRun, redisConnection, startBrandWorker } from "../src/queue/worker.js";
import { createRun } from "../src/queue/runs.js";
import type { DevReuser } from "../src/maintenance/dev-reuse.js";
import { testDb } from "./helpers-db.js";

const hasRedis = existsSync("/usr/bin/redis-server") || Boolean(process.env.TEST_REDIS_URL);
const PORT = 6391 + Math.floor(Math.random() * 500);
const URL_ = process.env.TEST_REDIS_URL ?? `redis://127.0.0.1:${PORT}/0`;
const TOKEN = "test-token-0123456789";
let redis: ChildProcess | undefined;
const out = mkdtempSync(join(tmpdir(), "out-"));

process.env.HARNESS_CONFIG = "config/harness.yaml";
const result = (link: string, published = 3): BrandResult => ({ link, brand: { brand: "A", market: "US", brand_type: "dtc", categories: ["Health & Wellness"],
  domain: new URL(link).hostname, affiliate_link: link, logo: null, about: null, existing: false }, published: [], held: [], review: [], costUsd: 0.01, llmCalls: 3,
  ...(published ? {} : {}) });
const wait = async (ok: () => Promise<boolean>, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await ok()) return; await new Promise(r => setTimeout(r, 100)); }
  throw new Error("timed out");
};

describe.skipIf(!hasRedis)("queue, worker and API (real Redis)", () => {
  beforeAll(async () => {
    if (!process.env.TEST_REDIS_URL) {
      redis = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
      await new Promise(r => setTimeout(r, 400));
    }
    _resetConfig();
    (cfg().queue as { out_dir: string }).out_dir = out;
  });
  afterAll(() => { redis?.kill(); rmSync(out, { recursive: true, force: true }); });
  beforeEach(async () => { const q = brandQueue(redisConnection(URL_)); await q.obliterate({ force: true }); await q.close(); });

  it("rejects calls without the token, dedupes links, runs every link once and serves the files", async () => {
    const { db, pg } = await testDb();
    const q = brandQueue(redisConnection(URL_));
    const app = makeApi({ db, queue: q, token: TOKEN });
    expect((await app.request("/runs/x")).status).toBe(401);
    expect((await app.request("/runs/x", { headers: { authorization: "Bearer wrong-token-0123456789" } })).status).toBe(401);
    expect((await app.request("/health")).status).toBe(200);
    const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
    const calls: string[] = [];
    const w = startBrandWorker(redisConnection(URL_), { db, store: pgStore(db),
      runBrand: async link => { calls.push(link); await new Promise(r => setTimeout(r, 50)); return result(link); } });
    const res = await app.request("/jobs", { method: "POST", headers: auth,
      body: JSON.stringify({ links: ["https://a.com/?sca_ref=1", "https://b.com/", "https://a.com/?sca_ref=1"] }) });
    expect(res.status).toBe(201);
    const { run_id, links } = await res.json() as { run_id: string; links: number };
    expect(links).toBe(2);
    await wait(async () => (await (await app.request(`/runs/${run_id}`, { headers: auth })).json() as { status: string }).status === "done");
    const s = await (await app.request(`/runs/${run_id}`, { headers: auth })).json() as Record<string, unknown>;
    expect(s).toMatchObject({ total: 2, done: 2, failed: 0, cost_usd: 0.02 });
    expect(calls.sort()).toEqual(["https://a.com/?sca_ref=1", "https://b.com/"]);
    const files = await (await app.request(`/runs/${run_id}/files`, { headers: auth })).json() as { files: string[] };
    expect(files.files).toHaveLength(5);
    const csv = await app.request(`/runs/${run_id}/files/offers.csv`, { headers: auth });
    expect(csv.headers.get("content-type")).toMatch(/text\/csv/);
    expect((await app.request(`/runs/${run_id}/files/..%2F..%2Fetc%2Fpasswd`, { headers: auth })).status).toBe(404);
    expect((await app.request("/jobs", { method: "POST", headers: auth, body: JSON.stringify({ links: [] }) })).status).toBe(400);
    await w.close(); await q.close(); await pg.close();
  }, 30000);

  it("retries a failing brand, then marks it failed and still finishes the run", async () => {
    const { db, pg } = await testDb();
    const q = brandQueue(redisConnection(URL_));
    let tries = 0;
    const w = startBrandWorker(redisConnection(URL_), { db, store: pgStore(db),
      runBrand: async link => { if (link.includes("bad")) { tries++; throw new Error("network down"); } return result(link); } });
    const { createRun } = await import("../src/queue/runs.js");
    const { runId, links } = await createRun(db, ["https://ok.com/", "https://bad.com/"], "test");
    await enqueueRun(q, runId, links, 50);
    await wait(async () => (await db.select().from(t.runs).where(eq(t.runs.id, runId)))[0]!.status !== "running");
    const items = await db.select().from(t.runItems).where(eq(t.runItems.runId, runId));
    expect(items.map(i => [i.link, i.status]).sort()).toEqual([["https://bad.com/", "failed"], ["https://ok.com/", "done"]]);
    expect(tries).toBe(cfg().queue.attempts);
    expect((await db.select().from(t.runs).where(eq(t.runs.id, runId)))[0]!.status).toBe("done");
    await w.close(); await q.close(); await pg.close();
  }, 30000);

  it("picks up a job after the worker dies mid-way and never runs one brand twice at the same time", async () => {
    const { db, pg } = await testDb();
    const q = brandQueue(redisConnection(URL_));
    const { createRun } = await import("../src/queue/runs.js");
    const fast = { stalledInterval: 300, lockDuration: 600 };
    let running = 0, peak = 0, finished = 0;
    let release: () => void = () => {};
    const hang = new Promise<void>(r => { release = r; });
    const w1 = startBrandWorker(redisConnection(URL_), { db, store: pgStore(db), workerOpts: fast,
      runBrand: async link => { running++; peak = Math.max(peak, running); await hang; running--; return result(link); } });
    const { runId, links } = await createRun(db, ["https://slow.com/"], "test");
    await enqueueRun(q, runId, links, 50);
    await wait(async () => running === 1);
    await w1.close(true);                       // worker tắt giữa chừng, không kịp báo xong
    running = 0;
    const w2 = startBrandWorker(redisConnection(URL_), { db, store: pgStore(db), workerOpts: fast,
      runBrand: async link => { running++; peak = Math.max(peak, running); await new Promise(r => setTimeout(r, 50)); running--; finished++; return result(link); } });
    await wait(async () => (await db.select().from(t.runs).where(eq(t.runs.id, runId)))[0]!.status === "done", 20000);
    expect(finished).toBe(1);
    expect(peak).toBe(1);

    // Hai run cùng domain cùng lúc: run thứ hai đợi, không chạy song song.
    const r2 = await createRun(db, ["https://same.com/?a=1"], "test");
    const r3 = await createRun(db, ["https://same.com/?b=2"], "test");
    let same = 0, samePeak = 0;
    await w2.close();
    const w3 = startBrandWorker(redisConnection(URL_), { db, store: pgStore(db), workerOpts: fast,
      runBrand: async link => { same++; samePeak = Math.max(samePeak, same); await new Promise(r => setTimeout(r, 300)); same--; return result(link); } });
    await enqueueRun(q, r2.runId, r2.links, 50);
    await enqueueRun(q, r3.runId, r3.links, 50);
    await new Promise(r => setTimeout(r, 1500));
    expect(samePeak).toBe(1);
    release();
    await w3.close(); await q.close(); await pg.close();
  }, 40000);

  it("lists links that are due: stale brands and new inputs Long enabled", async () => {
    const { db, pg } = await testDb();
    await db.insert(t.brands).values([
      { domain: "old.com", brand: "Old", affiliateLink: "https://old.com/?ref=1", lastRunAt: new Date(Date.now() - 30 * 86400_000) },
      { domain: "new.com", brand: "New", affiliateLink: "https://new.com/?ref=1", lastRunAt: new Date() }]);
    await db.insert(t.brandInputs).values([{ affiliateLink: "https://fresh.com/?ref=1" }, { affiliateLink: "https://off.com/?ref=1", enabled: false },
      { affiliateLink: "https://new.com/?ref=1" }]);
    expect((await dueLinks(db)).sort()).toEqual(["https://fresh.com/?ref=1", "https://old.com/?ref=1"]);
    await pg.close();
  });
  it("uses the dev reuse result when there is one, runs the brand in full otherwise, and survives a lookup error", async () => {
    const { db, pg } = await testDb();
    const q = brandQueue(redisConnection(URL_));
    const full: string[] = [];
    const devReuse: DevReuser = {
      finished: () => false,
      tryReuse: async link => {
        if (link.includes("boom")) throw new Error("dev_reuse table missing");
        return link.includes("dev") ? { ...result(link), review: ["reused from dev database"], costUsd: 0 } : null;
      },
    };
    const w = startBrandWorker(redisConnection(URL_), { db, store: pgStore(db), devReuse,
      runBrand: async link => { full.push(link); return result(link); } });
    const links = ["https://dev.com/", "https://new.com/", "https://boom.com/"];
    const { runId } = await createRun(db, links, "test");
    await enqueueRun(q, runId, links);
    await wait(async () => (await db.select().from(t.runs).where(eq(t.runs.id, runId)))[0]?.status === "done");
    expect(full.sort()).toEqual(["https://boom.com/", "https://new.com/"]);
    const items = await db.select().from(t.runItems).where(eq(t.runItems.runId, runId));
    const dev = items.find(i => i.link === "https://dev.com/")!;
    expect((dev.result as { review: string[] }).review).toEqual(["reused from dev database"]);
    expect(items.every(i => i.status === "done")).toBe(true);
    await w.close(); await q.close(); await pg.close();
  }, 30000);
});
