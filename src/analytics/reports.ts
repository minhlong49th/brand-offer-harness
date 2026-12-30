import { sql, type SQL } from "drizzle-orm";
import { cfg } from "../config.js";
import type { Db } from "../db/store.js";
import { thresholdReport } from "../report/thresholds.js";

/**
 * Báo cáo cố định, chỉ đọc, cho agent phân tích qua nhiều lần chạy (MCP tool analytics).
 * Chỉ có dữ liệu cho các lần chạy có ghi Postgres (không có HARNESS_NO_DB=1).
 */
export const REPORTS = ["sources", "runs", "llm_cost", "short_brands", "review_reasons", "outcomes", "thresholds"] as const;
export type ReportName = (typeof REPORTS)[number];

export const REPORT_HELP: Record<ReportName, string> = {
  sources: "per offer source (brand_site, simplycodes, goodshop, slickdeals, topup...): candidates, codes, cart tests, cart_ok rate, offers published",
  runs: "latest runs: start time, links, status, model cost, candidates, offers published",
  llm_cost: "model calls by step and model: calls, tokens, cost, average ms",
  short_brands: "brands with fewer published offers than min_offers, with last run time and review reasons",
  review_reasons: "how often each review reason appears on brands and on active offers",
  outcomes: "known offer outcomes (works, broken, gone) by where they came from",
  thresholds: "score threshold report: precision by score band and a suggested threshold once enough outcomes exist",
};

async function rows<T = Record<string, unknown>>(db: Db, q: SQL): Promise<T[]> {
  const res = await db.execute(q);
  const list = ((res as { rows?: T[] }).rows ?? (res as unknown as T[]));
  // numeric và bigint của Postgres về dạng chuỗi; đổi sang số cho dễ đọc.
  return list.map(r => Object.fromEntries(Object.entries(r as Record<string, unknown>).map(([k, v]) =>
    [k, typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && k !== "id" && k !== "run_id" ? Number(v) : typeof v === "bigint" ? Number(v) : v])) as T);
}

const since = (days: number) => sql`now() - make_interval(days => ${days})`;

export async function runReport(db: Db, name: ReportName, o: { days?: number; limit?: number } = {}): Promise<unknown> {
  const days = Math.min(Math.max(Math.trunc(o.days ?? 30), 1), 365);
  const limit = Math.min(Math.max(Math.trunc(o.limit ?? 20), 1), 100);
  switch (name) {
    case "sources": {
      const cand = await rows<{ source: string }>(db, sql`
        SELECT c.source,
               count(*)::int AS candidates,
               count(DISTINCT c.domain)::int AS brands,
               count(*) FILTER (WHERE c.kind = 'code')::int AS codes,
               count(v.id)::int AS cart_tests,
               count(v.id) FILTER (WHERE v.result = 'cart_ok')::int AS cart_ok,
               round(100.0 * count(v.id) FILTER (WHERE v.result = 'cart_ok') / nullif(count(v.id), 0), 1) AS cart_ok_pct
        FROM candidates c
        JOIN runs r ON r.id = c.run_id
        LEFT JOIN verifications v ON v.candidate_id = c.id
        WHERE r.started_at >= ${since(days)}
        GROUP BY c.source ORDER BY candidates DESC`);
      const pub = await rows<{ source: string; scored: number; published: number }>(db, sql`
        SELECT coalesce(source, 'unknown') AS source, count(*)::int AS scored, count(*) FILTER (WHERE published)::int AS published
        FROM offer_scores WHERE at >= ${since(days)} GROUP BY 1`);
      const bySource = new Map(pub.map(p => [p.source, p]));
      return { days, sources: cand.map(c => ({ ...c, offers_scored: bySource.get(c.source)?.scored ?? 0, offers_published: bySource.get(c.source)?.published ?? 0 })) };
    }
    case "runs":
      return { runs: await rows(db, sql`
        SELECT r.id AS run_id, r.started_at, r.finished_at, r.input_count AS links, r.status, r.source, r.cost_usd,
               (SELECT count(*)::int FROM candidates c WHERE c.run_id = r.id) AS candidates,
               (SELECT count(DISTINCT c.domain)::int FROM candidates c WHERE c.run_id = r.id) AS brands_with_candidates,
               (SELECT count(*)::int FROM offer_scores s WHERE s.run_id = r.id AND s.published) AS offers_published,
               (SELECT count(*)::int FROM llm_calls l WHERE l.run_id = r.id) AS llm_calls
        FROM runs r ORDER BY r.started_at DESC LIMIT ${limit}`) };
    case "llm_cost":
      return { days, steps: await rows(db, sql`
        SELECT step, model, count(*)::int AS calls, sum(input_tokens)::int AS input_tokens, sum(output_tokens)::int AS output_tokens,
               round(sum(cost_usd), 4) AS cost_usd, round(avg(ms))::int AS avg_ms
        FROM llm_calls WHERE at >= ${since(days)} GROUP BY step, model ORDER BY cost_usd DESC NULLS LAST, calls DESC`) };
    case "short_brands": {
      const min = cfg().min_offers;
      return { min_offers: min, brands: await rows(db, sql`
        SELECT b.domain, b.brand, b.market, b.platform, b.last_run_at,
               (SELECT count(*)::int FROM offers o WHERE o.domain = b.domain AND o.active AND o.published) AS published_offers,
               b.review_reasons
        FROM brands b
        WHERE (SELECT count(*) FROM offers o WHERE o.domain = b.domain AND o.active AND o.published) < ${min}
        ORDER BY b.last_run_at DESC NULLS LAST LIMIT ${limit}`) };
    }
    case "review_reasons": {
      // Lý do dài có chi tiết sau dấu ":" (ví dụ "simplycodes: HTTP 403"); gom theo phần trước dấu ":" để đếm.
      const brand = await rows(db, sql`
        SELECT split_part(x, ':', 1) AS reason, count(*)::int AS brands
        FROM brands, jsonb_array_elements_text(review_reasons) AS x
        GROUP BY 1 ORDER BY 2 DESC LIMIT ${limit}`);
      const offer = await rows(db, sql`
        SELECT split_part(x, ':', 1) AS reason, count(*)::int AS offers
        FROM offers, jsonb_array_elements_text(review_reasons) AS x
        WHERE active GROUP BY 1 ORDER BY 2 DESC LIMIT ${limit}`);
      return { brands: brand, offers: offer };
    }
    case "outcomes":
      return { days, outcomes: await rows(db, sql`
        SELECT source, outcome, count(*)::int AS n FROM offer_outcomes WHERE at >= ${since(days)}
        GROUP BY source, outcome ORDER BY source, outcome`) };
    case "thresholds": {
      const r = await thresholdReport(db, cfg());
      return { ready: r.ready, threshold: r.threshold, known_outcomes: r.known, weeks: Math.round(r.weeks * 10) / 10,
        suggestion: r.suggestion, buckets: r.buckets, by_source: r.bySource, markdown: r.markdown };
    }
  }
}
