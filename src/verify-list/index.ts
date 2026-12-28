import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { toCsvRows } from "./csv.js";
import { readOffers } from "./read.js";
import { verifyList, type ListStatus } from "./verify.js";
import type { Fetcher } from "../pipeline/probe.js";

/** Lệnh `harness verify <file.csv>`: kiểm danh sách offer có sẵn, ghi verified.csv (cột gốc + 3 cột kết quả) và summary.md. */
export async function runVerify(file: string, opts: VerifyOpts = {}) {
  return verifyText(readFileSync(file, "utf8"), { ...opts, label: opts.label ?? file });
}

export interface VerifyOpts { outDir?: string; fetcher?: Fetcher; log?: (s: string) => void; label?: string }

/** Như runVerify nhưng nhận nội dung CSV, cho MCP. */
export async function verifyText(csv: string, opts: VerifyOpts = {}) {
  const log = opts.log ?? ((s: string) => console.log(s));
  const outDir = opts.outDir ?? `${(process.env.HARNESS_OUT_DIR || "eval").replace(/\/+$/, "")}/verify/${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const read = readOffers(csv);
  log(`[verify] ${read.offers.length} offers, columns: ${Object.entries(read.mapped).map(([f, h]) => `${f}=${h}`).join(", ") || "none recognised"}`);
  for (const p of read.problems) log(`[verify] row ${p.row}: ${p.issue}`);
  const results = await verifyList(read.offers, { fetcher: opts.fetcher, onStore: (d, i, n) => log(`[verify] store ${i}/${n}: ${d}`) });
  const by = new Map(results.map(r => [r.row, r] as const));
  const now = new Date().toISOString();
  const rows = read.offers.map(o => {
    const r = by.get(o.row);
    const cells = [...o.cells];
    while (cells.length < read.header.length) cells.push("");
    return [...cells, r?.status ?? "error", r?.detail ?? "", now];
  });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(`${outDir}/verified.csv`, toCsvRows([...read.header, "verify_status", "verify_detail", "verified_at"], rows));
  const count = new Map<ListStatus, number>();
  for (const r of results) count.set(r.status, (count.get(r.status) ?? 0) + 1);
  const order: ListStatus[] = ["valid", "invalid", "expired", "not_found", "not_on_page", "untested", "blocked", "error"];
  const lines = [`# Verify ${opts.label ?? "offers"}`, "", `${read.offers.length} offers, ${new Set(read.offers.map(o => o.domain)).size} stores, ${now}`, "",
    "| status | offers |", "|---|---|", ...order.filter(s => count.get(s)).map(s => `| ${s} | ${count.get(s)} |`)];
  writeFileSync(`${outDir}/summary.md`, lines.join("\n") + "\n");
  log(lines.slice(4).join("\n"));
  log(`[verify] written ${outDir}/verified.csv`);
  return { outDir, results, read, counts: Object.fromEntries(count) as Partial<Record<ListStatus, number>> };
}
