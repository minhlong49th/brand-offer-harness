import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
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
import { REPORT_HELP, REPORTS, runReport } from "./analytics/reports.js";
import type { RoQuery } from "./analytics/sql-query.js";
import { toCsvRows } from "./verify-list/csv.js";
import { readOffers } from "./verify-list/read.js";
import type { ListStatus } from "./verify-list/verify.js";
import { CLEANUP_KINDS, cleanupTemp, DEFAULT_HOURS, DEFAULT_KINDS, MAX_HOURS, MIN_HOURS, type CleanupOpts } from "./maintenance/cleanup.js";

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const fail = (msg: string) => ({ content: [{ type: "text" as const, text: msg }], isError: true });

/** File của một run mà get_run_file trả nội dung; cùng danh sách với API (src/api.ts). */
const RUN_FILES = ["offers.csv", "results.json", "review.md", "report.md", "report.json"] as const;
const MAX_RUN_FILE_BYTES = 3_000_000;

/** Số link đã nhận qua MCP từ đầu ngày (UTC). */
async function linksToday(db: Db): Promise<number> {
  const start = new Date(); start.setUTCHours(0, 0, 0, 0);
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(t.runItems).innerJoin(t.runs, eq(t.runs.id, t.runItems.runId))
    .where(and(eq(t.runs.source, "mcp"), gte(t.runs.startedAt, start)));
  return r?.n ?? 0;
}

/** Lần verify chạy nền trong tiến trình MCP; kết quả cũng ghi ra file ở out_dir/verify-<id>. */
interface VerifyJob {
  id: string; status: "running" | "done" | "failed"; started_at: string; finished_at?: string; offers: number; stores: number;
  done_stores: number; counts?: Partial<Record<ListStatus, number>>; dir?: string; error?: string;
  results?: { row: number; domain: string | null; kind: string; code: string | null; target_url: string | null; status: string; detail: string }[];
}
const verifyJobs = new Map<string, VerifyJob>();
let verifyRunning = 0;

/** Bảng các offer thành CSV cho bộ đọc của verify; khoá của object là tên cột. */
function recordsToCsv(rows: Record<string, unknown>[]): string {
  const header = [...new Set(rows.flatMap(r => Object.keys(r)))];
  return toCsvRows(header, rows.map(r => header.map(h => (r[h] === null || r[h] === undefined ? "" : String(r[h])))));
}

/**
 * MCP server mỏng (C11): đưa link vào cùng hàng đợi và đọc trạng thái từ cùng DB. get_run_file chỉ đọc file kết quả của run.
 * cleanup_temp chỉ xóa file tạm trong các thư mục cố định (src/maintenance/cleanup.ts), không bao giờ xóa kết quả. Không có tool nào đổi cấu hình,
 * sửa exclusive_codes, duyệt offer hay import vào coupon-aggregator.
 */
type VerifyFn = typeof import("./verify-list/index.js").verifyText;
export function makeMcpServer(d: { db: Db; queue: Queue<BrandJob>; publicUrl?: string; verify?: VerifyFn; verifyFetcher?: import("./pipeline/probe.js").Fetcher; roQuery?: RoQuery;
  cleanupRoots?: CleanupOpts["roots"] }) {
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
  server.registerTool("get_run_file", {
    description: `Text of one output file of a finished run (${RUN_FILES.join(", ")}), for scripts that call MCP directly `
      + `instead of downloading through the API. Files can be large (offers.csv of 50 brands is tens of KB), so do not pass them through a model. `
      + `At most ${MAX_RUN_FILE_BYTES / 1_000_000} MB.`,
    inputSchema: { run_id: z.string().regex(/^[\w-]+$/), name: z.enum(RUN_FILES) }, annotations: { readOnlyHint: true } }, async ({ run_id, name }) => {
      const file = `${cfg().queue.out_dir}/${run_id}/${name}`;
      if (!existsSync(file)) return fail("file not found: the run may still be running, or the name is wrong");
      const size = statSync(file).size;
      if (size > MAX_RUN_FILE_BYTES) return fail(`${name} is ${size} bytes, over the ${MAX_RUN_FILE_BYTES} byte limit; download it with export and the API`);
      return { content: [{ type: "text" as const, text: readFileSync(file, "utf8") }] };
    });
  server.registerTool("analytics", {
    description: "Read-only reports across runs stored in Postgres (runs started with HARNESS_NO_DB=1 are not included). Reports: "
      + REPORTS.map(r => `${r} (${REPORT_HELP[r]})`).join("; ") + ". days limits the time window (default 30), limit the number of rows (default 20).",
    inputSchema: { report: z.enum(REPORTS), days: z.number().int().min(1).max(365).optional(), limit: z.number().int().min(1).max(100).optional() },
    annotations: { readOnlyHint: true } }, async ({ report, days, limit }) => {
      try { return text(await runReport(d.db, report, { ...(days ? { days } : {}), ...(limit ? { limit } : {}) })); }
      catch (e) { return fail(`report failed: ${String(e).slice(0, 300)}`); }
    });
  server.registerTool("describe_tables", { description: "Tables and columns of the harness database, for writing sql_query.",
    inputSchema: {}, annotations: { readOnlyHint: true } }, async () => {
      const res = await d.db.execute(sql`SELECT table_name, string_agg(column_name || ' ' || data_type, ', ' ORDER BY ordinal_position) AS columns
        FROM information_schema.columns WHERE table_schema = 'public' GROUP BY table_name ORDER BY table_name`);
      return text((res as { rows?: unknown[] }).rows ?? res);
    });
  if (d.roQuery) {
    const ro = d.roQuery;
    server.registerTool("sql_query", {
      description: "Run one read-only SELECT (or WITH) on the harness database as a SELECT-only user, at most 200 rows and 15 seconds. "
        + "Use describe_tables first. Prefer analytics for common questions.",
      inputSchema: { query: z.string().min(6).max(8000) }, annotations: { readOnlyHint: true } }, async ({ query }) => {
        try { return text(await ro(query)); } catch (e) { return fail(`query failed: ${String(e).slice(0, 300)}`); }
      });
  }
  server.registerTool("verify_offers", {
    description: `Check a list of existing offers: codes are tried in the store cart (Shopify, WooCommerce), deals are reloaded on their page. `
      + `Pass either csv (importer 18-column CSV or a NocoDB/Sheet export) or offers (objects with keys such as domain, kind, code, target_url, `
      + `value, title, ends, market). At most ${cfg().mcp.max_verify_per_call} offers per call. Runs in the background: returns verify_id, `
      + `then call get_verify. Nothing is changed in the stores or in coupon-aggregator.`,
    inputSchema: { csv: z.string().max(2_000_000).optional(), offers: z.array(z.record(z.string(), z.unknown())).optional() } },
    async ({ csv, offers }) => {
      const csvText = csv ?? (offers?.length ? recordsToCsv(offers) : "");
      if (!csvText.trim()) return fail("Pass csv or offers.");
      const read = readOffers(csvText);
      const max = cfg().mcp.max_verify_per_call;
      if (!read.offers.length) return fail(`No offers found. Problems: ${read.problems.map(p => `row ${p.row}: ${p.issue}`).join("; ") || "none"}`);
      if (read.offers.length > max) return fail(`At most ${max} offers per call; got ${read.offers.length}. Split the list.`);
      if (verifyRunning >= 2) return fail("Two verify jobs are already running; try again when one finishes (get_verify).");
      const id = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const stores = new Set(read.offers.map(o => o.domain).filter(Boolean)).size;
      const job: VerifyJob = { id, status: "running", started_at: new Date().toISOString(), offers: read.offers.length, stores, done_stores: 0 };
      verifyJobs.set(id, job);
      verifyRunning++;
      const dir = `${cfg().queue.out_dir}/verify-${id}`;
      const { verifyText } = await import("./verify-list/index.js");
      void (d.verify ?? verifyText)(csvText, { outDir: dir, label: `MCP ${id}`, fetcher: d.verifyFetcher,
        log: (line: string) => { const m = line.match(/store (\d+)\/\d+/); if (m) job.done_stores = Number(m[1]) - 1; } })
        .then(r => {
          const byRow = new Map(r.read.offers.map(o => [o.row, o] as const));
          Object.assign(job, { status: "done", finished_at: new Date().toISOString(), done_stores: stores, counts: r.counts, dir: resolve(r.outDir),
            results: r.results.map(x => { const o = byRow.get(x.row); return { row: x.row, domain: o?.domain ?? null, kind: o?.kind ?? "", code: o?.code ?? null,
              target_url: o?.target_url ?? null, status: x.status, detail: x.detail }; }) });
        })
        .catch(e => Object.assign(job, { status: "failed", finished_at: new Date().toISOString(), error: String(e).slice(0, 300) }))
        .finally(() => { verifyRunning--; });
      return text({ verify_id: id, offers: read.offers.length, stores, columns: read.mapped,
        problems: read.problems.slice(0, 20).map(p => `row ${p.row}: ${p.issue}`) });
    });
  server.registerTool("get_verify", { description: "Status and results of a verify_offers job: counts by status and one line per offer (status, detail).",
    inputSchema: { verify_id: z.string().regex(/^[\w-]+$/) }, annotations: { readOnlyHint: true } }, async ({ verify_id }) => {
      const j = verifyJobs.get(verify_id);
      if (!j) return fail("verify job not found (jobs are kept in memory until the MCP server restarts)");
      return text(j);
    });
  server.registerTool("cleanup_temp", {
    description: "Delete temporary files the harness leaves behind, so the server disk does not grow over time. "
      + "tmp: folders Chromium and Playwright leave in the OS temp folder when a browser is stopped mid-run. "
      + "partials: results.partial.jsonl of finished batch runs (results.json already holds the same data). "
      + "logs: *.log in the logs folder of the output volume (off unless listed in include). "
      + `Only files untouched for older_than_hours (default ${DEFAULT_HOURS}, at least ${MIN_HOURS}) are deleted, so a run in progress is not touched. `
      + "Run results (offers.csv, results.json, review.md, report files), verify results, link files, config, .env and the database are never deleted; "
      + "their sizes are listed under not_touched. Takes no paths. Set dry_run to see what would be deleted and how big it is, without deleting. "
      + "Cleans only the container this MCP server runs in; the worker has its own temp folder (run `pnpm harness cleanup` there).",
    inputSchema: {
      dry_run: z.boolean().optional(),
      older_than_hours: z.number().min(MIN_HOURS).max(MAX_HOURS).optional(),
      include: z.array(z.enum(CLEANUP_KINDS)).min(1).max(CLEANUP_KINDS.length).optional(),
    },
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false } }, async ({ dry_run, older_than_hours, include }) => {
      try {
        const r = cleanupTemp({ dryRun: dry_run ?? false, olderThanHours: older_than_hours ?? DEFAULT_HOURS, include: include ?? DEFAULT_KINDS,
          browserBusy: verifyRunning > 0, ...(d.cleanupRoots ? { roots: d.cleanupRoots } : {}) });
        return text({ ...r, deleted: r.deleted.slice(0, 200), skipped: r.skipped.slice(0, 50), deleted_count: r.deleted.length, skipped_count: r.skipped.length });
      } catch (e) { return fail(`cleanup failed: ${String(e).slice(0, 300)}`); }
    });
  return server;
}

const sameToken = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** MCP qua HTTP (Streamable HTTP, không giữ phiên) sau header Authorization: Bearer MCP_TOKEN. */
export function makeMcpHttp(d: { db: Db; queue: Queue<BrandJob>; token: string; publicUrl?: string; roQuery?: RoQuery }) {
  if (!d.token || d.token.length < 16) throw new Error("MCP_TOKEN must be set (16+ characters)");
  const app = new Hono();
  app.all("/mcp", async c => {
    const h = c.req.header("authorization") ?? "";
    if (!h.startsWith("Bearer ") || !sameToken(h.slice(7), d.token)) return c.json({ error: "unauthorized" }, 401);
    const { token: _token, ...deps } = d;
    const server = makeMcpServer(deps);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });
  return app;
}
