import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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

export const PARTIAL_FILE = "results.partial.jsonl";

/**
 * Kết quả đã ghi dần của một lô (mỗi dòng một brand). Dòng hỏng ở cuối (tiến trình bị dừng giữa lúc ghi) bị bỏ qua.
 * Có results.json thì đọc nó trước rồi ghép các dòng của results.partial.jsonl lên (cùng link thì dòng partial thắng), để lô
 * đã xong mà file partial bị cleanup_temp xóa vẫn chạy tiếp được bằng --resume mà không chạy lại brand cũ.
 */
export function readPartial(outDir: string): BrandResult[] {
  const byLink = new Map<string, BrandResult>();
  const final = `${outDir}/results.json`;
  if (existsSync(final)) {
    try {
      const arr = JSON.parse(readFileSync(final, "utf8")) as unknown;
      if (Array.isArray(arr)) for (const r of arr as BrandResult[]) if (r && typeof r.link === "string") byLink.set(r.link, r);
    } catch { /* results.json hỏng: chỉ dùng partial */ }
  }
  const f = `${outDir}/${PARTIAL_FILE}`;
  if (existsSync(f)) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line) as BrandResult; byLink.delete(r.link); byLink.set(r.link, r); } catch { /* dòng ghi dở */ }
    }
  }
  return [...byLink.values()];
}

/** Ghi offers.csv, review.md, results.json từ results.partial.jsonl, cho lô bị dừng giữa chừng (deploy lại, hết RAM). */
export function exportPartial(outDir: string) {
  const results = readPartial(outDir);
  if (!results.length) throw new Error(`no ${PARTIAL_FILE} with results in ${outDir}`);
  return { brands: results.length, ...writeOutputs(results, outDir) };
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
  const all = readLinks(src);
  // Mỗi brand xong được ghi ngay vào results.partial.jsonl, để lô bị dừng (deploy lại, container khởi động lại) không mất gì.
  // Chạy lại với --resume <thư mục lô> thì bỏ qua link đã xong và ghép kết quả cũ vào file cuối.
  mkdirSync(outDir, { recursive: true });
  const before = readPartial(outDir);
  const doneLinks = new Set(before.map(r => r.link));
  const links = all.filter(l => !doneLinks.has(l));
  if (before.length) log.info({ out: outDir, done: before.length, left: links.length }, "resuming batch");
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
  const fresh: BrandResult[] = await pool(links, cfg().concurrency, async l => {
    let r: BrandResult;
    // Một brand ném lỗi không được làm hỏng cả lô.
    try { r = await runBrand(l, { store, runId, sink, ...(driver ? { driver } : {}) }); }
    catch (e) { r = { link: l, brand: null, published: [], held: [], review: [`error: ${String(e).slice(0, 300)}`], costUsd: 0, llmCalls: 0 }; }
    appendFileSync(`${outDir}/${PARTIAL_FILE}`, JSON.stringify(r) + "\n");
    log.info({ link: l, published: r.published.length, review: r.review.length, cost: r.costUsd }, "brand done");
    return r;
  });
  const results = [...before, ...fresh];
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
  const summary = { brands: results.length, rows: rows.length, csv_errors: errors.length, topup_mode: cfg().topup.mode, ...(tokens ? { tokens_by_step: tokens } : {}),
    brands_with_3_offers: results.filter(r => r.published.length >= cfg().min_offers).length,
    avg_cost_usd_per_brand: results.length ? +(cost / results.length).toFixed(5) : 0, out: outDir, report };
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}
