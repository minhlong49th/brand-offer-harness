import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Hono } from "hono";
import { z } from "zod";
import type { Queue } from "bullmq";
import { cfg } from "./config.js";
import type { Db } from "./db/store.js";
import { createRun, dueLinks, runSummary, type BrandJob } from "./queue/runs.js";
import { enqueueRun } from "./queue/worker.js";

const FILES = ["offers.csv", "review.md", "results.json", "report.md", "report.json"] as const;
const TYPES: Record<string, string> = { "offers.csv": "text/csv; charset=utf-8", "review.md": "text/markdown; charset=utf-8", "results.json": "application/json",
  "report.md": "text/markdown; charset=utf-8", "report.json": "application/json" };

const sameToken = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * API cho n8n (C8). Mọi đường dẫn trừ /health cần Authorization: Bearer API_TOKEN. API chỉ nhận link và trả trạng thái,
 * không đổi cấu hình, không duyệt offer và không import vào coupon-aggregator.
 */
export function makeApi(d: { db: Db; queue: Queue<BrandJob>; token: string }) {
  if (!d.token || d.token.length < 16) throw new Error("API_TOKEN must be set (16+ characters)");
  const app = new Hono();
  app.get("/health", c => c.json({ ok: true }));
  app.use("*", async (c, next) => {
    const h = c.req.header("authorization") ?? "";
    if (!h.startsWith("Bearer ") || !sameToken(h.slice(7), d.token)) return c.json({ error: "unauthorized" }, 401);
    await next();
  });
  const Body = z.object({ links: z.array(z.string().min(4).max(2000)).min(1), source: z.string().max(20).default("n8n") });
  app.post("/jobs", async c => {
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "body must be { links: string[], source?: string }" }, 400);
    const max = cfg().queue.max_links_per_job;
    if (parsed.data.links.length > max) return c.json({ error: `at most ${max} links per job` }, 400);
    const { runId, links } = await createRun(d.db, parsed.data.links, parsed.data.source);
    await enqueueRun(d.queue, runId, links);
    return c.json({ run_id: runId, links: links.length }, 201);
  });
  app.get("/due", async c => c.json({ links: await dueLinks(d.db) }));
  app.get("/runs/:id", async c => {
    const s = await runSummary(d.db, c.req.param("id"));
    return s ? c.json(s) : c.json({ error: "not found" }, 404);
  });
  app.get("/runs/:id/files", async c => {
    const id = c.req.param("id");
    if (!/^[\w-]+$/.test(id)) return c.json({ error: "bad id" }, 400);
    const dir = `${cfg().queue.out_dir}/${id}`;
    return c.json({ files: FILES.filter(f => existsSync(`${dir}/${f}`)).map(f => `/runs/${id}/files/${f}`) });
  });
  app.get("/runs/:id/files/:name", async c => {
    const id = c.req.param("id"), name = c.req.param("name");
    if (!/^[\w-]+$/.test(id) || !(FILES as readonly string[]).includes(name)) return c.json({ error: "not found" }, 404);
    const file = `${cfg().queue.out_dir}/${id}/${name}`;
    if (!existsSync(file)) return c.json({ error: "not found" }, 404);
    return c.body(readFileSync(file), 200, { "content-type": TYPES[name]!, "content-disposition": `attachment; filename="${id}-${name}"` });
  });
  return app;
}
