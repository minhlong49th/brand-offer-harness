import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Queue } from "bullmq";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { cfg } from "./config.js";
import * as t from "./db/schema.js";
import type { Db } from "./db/store.js";
import { createRun, runSummary, type BrandJob } from "./queue/runs.js";
import { enqueueRun } from "./queue/worker.js";

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const fail = (msg: string) => ({ content: [{ type: "text" as const, text: msg }], isError: true });

/** Số link đã nhận qua MCP từ đầu ngày (UTC). */
async function linksToday(db: Db): Promise<number> {
  const start = new Date(); start.setUTCHours(0, 0, 0, 0);
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(t.runItems).innerJoin(t.runs, eq(t.runs.id, t.runItems.runId))
    .where(and(eq(t.runs.source, "mcp"), gte(t.runs.startedAt, start)));
  return r?.n ?? 0;
}

/**
 * MCP server mỏng (C11): đưa link vào cùng hàng đợi và đọc trạng thái từ cùng DB. Không có tool nào đổi cấu hình,
 * sửa exclusive_codes, duyệt offer hay import vào coupon-aggregator.
 */
export function makeMcpServer(d: { db: Db; queue: Queue<BrandJob>; publicUrl?: string }) {
  const server = new McpServer({ name: "brand-offer-harness", version: "1.0.0" });
  const enqueue = async (links: string[]) => {
    const c = cfg().mcp;
    if (links.length > c.max_links_per_call) return fail(`At most ${c.max_links_per_call} links per call. Use n8n for bigger batches.`);
    const used = await linksToday(d.db);
    if (used + links.length > c.max_links_per_day) return fail(`Daily MCP limit is ${c.max_links_per_day} links; ${used} used today.`);
    const { runId, links: uniq } = await createRun(d.db, links, "mcp");
    await enqueueRun(d.queue, runId, uniq);
    return text({ run_id: runId, links: uniq.length });
  };
  server.registerTool("research_brand", { description: "Queue one affiliate link for brand and offer research. Returns run_id.",
    inputSchema: { link: z.string().min(4).max(2000) } }, async ({ link }) => enqueue([link]));
  server.registerTool("run_batch", { description: `Queue up to ${cfg().mcp.max_links_per_call} affiliate links. Returns run_id.`,
    inputSchema: { links: z.array(z.string().min(4).max(2000)).min(1) } }, async ({ links }) => enqueue(links));
  server.registerTool("get_run", { description: "Status of a run: brands done, failed, needing review, offers published, cost.",
    inputSchema: { run_id: z.string().regex(/^[\w-]+$/) }, annotations: { readOnlyHint: true } },
    async ({ run_id }) => { const s = await runSummary(d.db, run_id); return s ? text(s) : fail("run not found"); });
  server.registerTool("get_brand", { description: "Brand info and published offers for a domain.",
    inputSchema: { domain: z.string().min(3).max(253) }, annotations: { readOnlyHint: true } }, async ({ domain }) => {
      const [b] = await d.db.select().from(t.brands).where(eq(t.brands.domain, domain.toLowerCase().replace(/^www\./, "")));
      if (!b) return fail("brand not found");
      const offers = await d.db.select({ kind: t.offers.kind, code: t.offers.code, title: t.offers.title, discount_type: t.offers.discountType,
        value: t.offers.value, min_order: t.offers.minOrder, ends: t.offers.ends, score: t.offers.score, status: t.offers.status })
        .from(t.offers).where(and(eq(t.offers.domain, b.domain), eq(t.offers.active, true), eq(t.offers.published, true))).orderBy(desc(t.offers.score));
      return text({ domain: b.domain, brand: b.brand, market: b.market, brand_type: b.brandType, categories: b.categories, logo: b.logo,
        about: b.about, last_run_at: b.lastRunAt, needs_review: b.needsReview, review_reasons: b.reviewReasons, offers });
    });
  server.registerTool("list_review", { description: "Items waiting for review and why. Reviewing itself happens in NocoDB.",
    inputSchema: { run_id: z.string().regex(/^[\w-]+$/).optional() }, annotations: { readOnlyHint: true } }, async ({ run_id }) => {
      if (run_id) {
        const items = await d.db.select().from(t.runItems).where(and(eq(t.runItems.runId, run_id), eq(t.runItems.needsReview, true)));
        return text(items.map(i => ({ link: i.link, status: i.status, review: ((i.result as { review?: string[] } | null)?.review ?? []).slice(0, 20) })));
      }
      const offers = await d.db.execute(sql`SELECT domain, code, title, score, review_reasons FROM v_review_offers ORDER BY updated_at DESC LIMIT 50`);
      const brands = await d.db.select({ domain: t.brands.domain, reasons: t.brands.reviewReasons }).from(t.brands).where(eq(t.brands.needsReview, true)).limit(50);
      return text({ offers: (offers as { rows?: unknown[] }).rows ?? offers, brands });
    });
  server.registerTool("export", { description: "Download links (or local paths) for offers.csv and review.md of a finished run. Does not import anything.",
    inputSchema: { run_id: z.string().regex(/^[\w-]+$/) }, annotations: { readOnlyHint: true } }, async ({ run_id }) => {
      const dir = `${cfg().queue.out_dir}/${run_id}`;
      const files = ["offers.csv", "review.md", "report.md"].filter(f => existsSync(`${dir}/${f}`));
      if (!files.length) return fail("no files yet: the run may still be running");
      return text(files.map(f => d.publicUrl ? `${d.publicUrl.replace(/\/$/, "")}/runs/${run_id}/files/${f}` : resolve(dir, f)));
    });
  return server;
}

const sameToken = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** MCP qua HTTP (Streamable HTTP, không giữ phiên) sau header Authorization: Bearer MCP_TOKEN. */
export function makeMcpHttp(d: { db: Db; queue: Queue<BrandJob>; token: string; publicUrl?: string }) {
  if (!d.token || d.token.length < 16) throw new Error("MCP_TOKEN must be set (16+ characters)");
  const app = new Hono();
  app.all("/mcp", async c => {
    const h = c.req.header("authorization") ?? "";
    if (!h.startsWith("Bearer ") || !sameToken(h.slice(7), d.token)) return c.json({ error: "unauthorized" }, 401);
    const server = makeMcpServer(d);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });
  return app;
}
