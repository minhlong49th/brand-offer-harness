import { sql } from "drizzle-orm";
import type { HarnessConfig } from "../config.js";
import type { Db } from "../db/store.js";

interface Row { outcome: string; outcome_source: string; score: number; source: string | null; verified: boolean }
export interface Bucket { from: number; to: number; n: number; works: number; broken: number; precision: number | null }
export interface ThresholdReport {
  threshold: number; known: number; weeks: number; buckets: Bucket[]; missedGood: number;
  bySource: { source: string; verified: boolean; n: number; precision: number | null }[];
  suggestion: { threshold: number; precision: number; change: number } | null; ready: boolean; markdown: string;
}

const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Báo cáo hằng tuần theo mục C7: chia offer theo khoảng điểm, đo tỷ lệ đúng từ kết quả thật (thử giỏ lại, Long duyệt),
 * đếm offer tốt bị giữ dưới ngưỡng, và tìm ngưỡng thấp nhất vẫn đạt target_precision. Báo cáo chỉ đề xuất; Long tự đổi.
 */
export async function thresholdReport(db: Db, c: HarnessConfig, now = new Date()): Promise<ThresholdReport> {
  const tt = c.threshold_tracking;
  const res = await db.execute(sql`
    SELECT v.outcome, v.outcome_source, v.score, s.source, (s.parts ? 'cart') AS verified
    FROM v_offer_outcomes_scored v
    JOIN LATERAL (SELECT source, parts FROM offer_scores s WHERE s.offer_id = v.offer_id AND s.at <= v.at ORDER BY s.at DESC, s.id DESC LIMIT 1) s ON true
    WHERE v.outcome IN ('works', 'broken')`);
  const rows = ((res as { rows?: Row[] }).rows ?? (res as unknown as Row[])).map(r => ({ ...r, score: Number(r.score) }));
  const first = await db.execute(sql`SELECT min(at) AS first FROM offer_scores`);
  const firstAt = ((first as { rows?: { first: string | Date | null }[] }).rows ?? (first as unknown as { first: string | Date | null }[]))[0]?.first;
  const weeks = firstAt ? (now.getTime() - new Date(firstAt).getTime()) / (7 * 86400_000) : 0;
  const size = tt.bucket_size;
  const buckets: Bucket[] = [];
  for (let from = 0; from < 1 - 1e-9; from = r2(from + size)) {
    const to = r2(from + size);
    const inB = rows.filter(x => x.score >= from - 1e-9 && (x.score < to - 1e-9 || (to >= 1 && x.score <= 1)));
    const works = inB.filter(x => x.outcome === "works").length;
    buckets.push({ from, to, n: inB.length, works, broken: inB.length - works, precision: inB.length ? works / inB.length : null });
  }
  const missedGood = rows.filter(x => x.outcome_source === "long_review" && x.outcome === "works" && x.score < c.publish_threshold).length;
  const groups = new Map<string, Row[]>();
  for (const x of rows) { const k = `${x.source ?? "?"}|${x.verified}`; groups.set(k, [...(groups.get(k) ?? []), x]); }
  const bySource = [...groups].map(([k, xs]) => ({ source: k.split("|")[0]!, verified: k.endsWith("true"), n: xs.length,
    precision: xs.length ? xs.filter(x => x.outcome === "works").length / xs.length : null })).sort((a, b) => a.source.localeCompare(b.source));

  let suggestion: ThresholdReport["suggestion"] = null;
  for (let t = 0; t <= 1 + 1e-9; t = r2(t + size)) {
    const above = rows.filter(x => x.score >= t - 1e-9);
    if (!above.length) break;
    const p = above.filter(x => x.outcome === "works").length / above.length;
    if (p >= tt.target_precision) {
      const active = await db.execute(sql`SELECT score FROM offers WHERE active`);
      const scores = ((active as { rows?: { score: number }[] }).rows ?? (active as unknown as { score: number }[])).map(x => Number(x.score));
      const cur = c.publish_threshold;
      const change = scores.filter(s => s >= t - 1e-9).length - scores.filter(s => s >= cur - 1e-9).length;
      suggestion = { threshold: t, precision: p, change };
      break;
    }
  }
  const ready = rows.length >= tt.min_outcomes_for_change && weeks >= tt.min_weeks_for_change;

  const md: string[] = [`# Báo cáo ngưỡng đăng (${now.toISOString().slice(0, 10)})`, "",
    `Ngưỡng hiện tại: ${c.publish_threshold}. Mục tiêu tỷ lệ đúng: ${pct(tt.target_precision)}. Đã biết kết quả: ${rows.length} offer trong ${weeks.toFixed(1)} tuần.`, "",
    "| Khoảng điểm | Số offer | Dùng được | Sai | Tỷ lệ đúng |", "|---|---|---|---|---|",
    ...buckets.filter(b => b.n).map(b => `| ${b.from.toFixed(2)}–${b.to.toFixed(2)} | ${b.n} | ${b.works} | ${b.broken} | ${pct(b.precision)} |`), "",
    `Offer dưới ngưỡng mà Long đã approve: ${missedGood}.`, "",
    "| Nguồn | Đã thử giỏ | Số offer | Tỷ lệ đúng |", "|---|---|---|---|",
    ...bySource.map(s => `| ${s.source} | ${s.verified ? "có" : "không"} | ${s.n} | ${pct(s.precision)} |`), ""];
  if (!suggestion) md.push("Chưa có ngưỡng nào đạt mục tiêu tỷ lệ đúng.");
  else if (!ready) md.push(`Ngưỡng thấp nhất đạt mục tiêu hiện là ${suggestion.threshold} (${pct(suggestion.precision)}). Chưa đề xuất đổi: cần ít nhất ${tt.min_outcomes_for_change} offer đã biết kết quả và ${tt.min_weeks_for_change} tuần dữ liệu.`);
  else if (Math.abs(suggestion.threshold - c.publish_threshold) < 1e-9) md.push(`Ngưỡng ${c.publish_threshold} đang là ngưỡng thấp nhất đạt mục tiêu. Không cần đổi.`);
  else md.push(`Đề xuất: đổi publish_threshold sang ${suggestion.threshold} (tỷ lệ đúng ${pct(suggestion.precision)}). Số offer đang có sẽ ${suggestion.change >= 0 ? "thêm" : "bớt"} ${Math.abs(suggestion.change)}. Long tự đổi trong harness.yaml; lần chạy sau ghi vào threshold_history.`);
  return { threshold: c.publish_threshold, known: rows.length, weeks, buckets, missedGood, bySource, suggestion, ready, markdown: md.join("\n") + "\n" };
}
