import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cfg } from "./config.js";
import { toCsv, toRows } from "./export/csv.js";
import { toReviewMd } from "./export/review.js";
import { runReport } from "./export/run-report.js";
import { log } from "./log.js";
import { openPgStore } from "./db/client.js";
import { lazyDriver } from "./browser/index.js";
import { memoryStore, type Store } from "./db/store.js";
import { runBrand, type BrandResult } from "./pipeline/run-brand.js";
import { memorySink } from "./db/sink.js";
import type { LlmCallRecord } from "./llm/gateway.js";

/** Đọc link từ file (mỗi dòng một link) hoặc "gold" để lấy affiliate_link của eval/gold. */
export function readLinks(src: string): string[] {
  if (src === "gold") return readdirSync("eval/gold").filter(f => f.endsWith(".json"))
    .map(f => JSON.parse(readFileSync(`eval/gold/${f}`, "utf8")).affiliate_link as string);
  return readFileSync(src, "utf8").split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith("#"));
}

/** Ghi offers.csv (18 cột của importer), review.md và results.json cho một lần chạy. */
export function writeOutputs(results: BrandResult[], outDir: string) {
  const { rows, errors } = toRows(results.filter(r => r.brand).map(r => ({ brand: r.brand!, offers: r.published })));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(`${outDir}/offers.csv`, toCsv(rows));
  writeFileSync(`${outDir}/review.md`, toReviewMd(results, errors));
  writeFileSync(`${outDir}/results.json`, JSON.stringify(results, null, 2));
  const report = runReport(results, cfg().min_offers);
  writeFileSync(`${outDir}/report.md`, report.markdown);
  writeFileSync(`${outDir}/report.json`, JSON.stringify(report.summary, null, 2));
  return { rows, errors, report: report.summary };
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]!); }
  }));
  return out;
}

/** Một lệnh cho cả lô: chạy từng brand, ghi offers.csv, review.md, results.json và in chi phí model trung bình. */
/** Thư mục gốc cho kết quả. Trên VPS đặt HARNESS_OUT_DIR=/app/out (volume) để deploy lại không làm mất kết quả. */
export function outRoot(): string {
  return (process.env.HARNESS_OUT_DIR || "eval").replace(/\/+$/, "");
}

export async function runBatch(src: string, outDir = `${outRoot()}/runs/${new Date().toISOString().replace(/[:.]/g, "-")}`) {
  const links = readLinks(src);
  const runId = `run-${Date.now()}`;
  const driver = cfg().verify.enabled && cfg().verify.playwright_fallback ? lazyDriver() : undefined;
  const pg = process.env.DATABASE_URL && process.env.HARNESS_NO_DB !== "1" ? openPgStore(process.env.DATABASE_URL) : null;
  const store: Store = pg?.store ?? memoryStore();
  if (!pg) log.warn("no DATABASE_URL: results are kept in memory only for this run");
  await store.startRun(runId, links.length);
  if (await store.noteScoring(cfg().publish_threshold, { ...cfg().scoring })) log.info("publish_threshold or scoring changed: recorded in threshold_history");
  // Không có Postgres thì vẫn giữ số token của từng lần gọi model, để đo chi phí khi .env chưa có giá token.
  const calls: LlmCallRecord[] = [];
  const sink = pg?.sink ?? memorySink(calls);
  const results: BrandResult[] = await pool(links, cfg().concurrency, async l => {
    const r = await runBrand(l, { store, runId, sink, ...(driver ? { driver } : {}) });
    log.info({ link: l, published: r.published.length, review: r.review.length, cost: r.costUsd }, "brand done");
    return r;
  });
  const { rows, errors, report } = writeOutputs(results, outDir);
  const cost = results.reduce((a, r) => a + r.costUsd, 0);
  await store.finishRun(runId, "done", cost);
  await driver?.shutdown();
  await pg?.close();
  let tokens: Record<string, { calls: number; input: number; output: number }> | undefined;
  if (!pg) {
    tokens = {};
    for (const c of calls) {
      const t = (tokens[c.step] ??= { calls: 0, input: 0, output: 0 });
      t.calls++; t.input += c.inputTokens; t.output += c.outputTokens;
    }
    writeFileSync(`${outDir}/llm_calls.json`, JSON.stringify(calls, null, 2));
  }
  const summary = { brands: links.length, rows: rows.length, csv_errors: errors.length, topup_mode: cfg().topup.mode, ...(tokens ? { tokens_by_step: tokens } : {}),
    brands_with_3_offers: results.filter(r => r.published.length >= cfg().min_offers).length,
    avg_cost_usd_per_brand: links.length ? +(cost / links.length).toFixed(5) : 0, out: outDir, report };
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}
