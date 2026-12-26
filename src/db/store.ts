import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Candidate, Offer } from "../schema.js";
import type { Page } from "../pipeline/collect-pages.js";
import * as t from "./schema.js";
import type { CodeCheck } from "../pipeline/verify/types.js";

export type Db = PgDatabase<PgQueryResultHKT, typeof t>;

export interface BrandRow {
  domain: string; brand: string; affiliateLink: string; platform: string; currency: string | null; market: string | null;
  brandType: string | null; logo: string | null; about: string | null; categories: string[];
  evidence: Record<string, unknown>; notes: string[];
}

/** Chỗ lưu dùng chung cho pipeline. Bản Postgres ghi thật; bản bộ nhớ cho CLI chạy thử và test. */
export interface Store {
  startRun(id: string, inputCount: number): Promise<void>;
  finishRun(id: string, status: "done" | "failed", costUsd: number): Promise<void>;
  /** Trả các trang có sha256 khác lần trước (hoặc mới), và ghi sha256 mới. */
  changedPages(domain: string, pages: Page[]): Promise<Page[]>;
  lastCandidates(domain: string): Promise<Candidate[]>;
  exclusiveCodes(domain: string): Promise<Candidate[]>;
  /** Brand đã chạy trước đó (đã có trong DB), hoặc null. */
  getBrand(domain: string): Promise<BrandRow | null>;
  saveBrand(b: BrandRow): Promise<void>;
  saveCandidates(runId: string, domain: string, cands: Candidate[], dropped: { c: Candidate; reason: string }[]): Promise<void>;
  saveVerifications(runId: string, domain: string, checks: CodeCheck[]): Promise<void>;
  queueBrowserJobs(runId: string, domain: string, codes: string[]): Promise<void>;
  saveOffers(domain: string, offers: (Offer & { published: boolean })[], threshold: number): Promise<void>;
}

const toCandidate = (r: typeof t.candidates.$inferSelect | typeof t.offers.$inferSelect): Candidate => ({
  kind: r.kind as Candidate["kind"], code: r.code, discount_type: r.discountType as Candidate["discount_type"], value: r.value,
  min_order: r.minOrder, product: r.product, first_order_only: r.firstOrderOnly, ends: r.ends, target_url: r.targetUrl,
  source: r.source as Candidate["source"], evidence: r.evidence, status: r.status as Candidate["status"],
} as Candidate);

const candCols = (c: Candidate) => ({
  kind: c.kind, code: c.code, discountType: c.discount_type, value: c.value, minOrder: c.min_order, product: c.product,
  firstOrderOnly: c.first_order_only, ends: c.ends, targetUrl: c.target_url, source: c.source, evidence: c.evidence, status: c.status,
});

export function pgStore(db: Db): Store {
  return {
    async startRun(id, inputCount) { await db.insert(t.runs).values({ id, inputCount }); },
    async finishRun(id, status, costUsd) {
      await db.update(t.runs).set({ status, costUsd: costUsd.toFixed(4), finishedAt: new Date() }).where(eq(t.runs.id, id));
    },
    async changedPages(domain, pages) {
      const old = await db.select().from(t.pages).where(eq(t.pages.domain, domain));
      const byUrl = new Map(old.map(p => [p.url, p.sha256]));
      const changed = pages.filter(p => byUrl.get(p.url) !== p.sha256);
      for (const p of pages) {
        await db.insert(t.pages).values({ domain, url: p.url, kind: p.kind, sha256: p.sha256 })
          .onConflictDoUpdate({ target: t.pages.url, set: { sha256: p.sha256, kind: p.kind, fetchedAt: new Date() } });
      }
      return changed;
    },
    async lastCandidates(domain) {
      const last = await db.select({ runId: t.candidates.runId }).from(t.candidates).where(eq(t.candidates.domain, domain))
        .orderBy(desc(t.candidates.id)).limit(1);
      if (!last[0]) return [];
      const rows = await db.select().from(t.candidates)
        .where(and(eq(t.candidates.domain, domain), eq(t.candidates.runId, last[0].runId), isNull(t.candidates.dropped)));
      return rows.map(toCandidate);
    },
    async exclusiveCodes(domain) {
      const rows = await db.select().from(t.exclusiveCodes).where(eq(t.exclusiveCodes.domain, domain));
      return rows.map(r => ({
        kind: "code", code: r.code, discount_type: r.discountType as Candidate["discount_type"], value: r.value, min_order: r.minOrder,
        product: null, first_order_only: false, ends: r.ends, target_url: null, source: "exclusive", status: "user_provided",
        evidence: { url: `https://${domain}/`, quote: r.note ?? `exclusive code ${r.code} entered by ${r.addedBy}`, fetched_at: new Date().toISOString() },
      }));
    },
    async getBrand(domain) {
      const [r] = await db.select().from(t.brands).where(eq(t.brands.domain, domain));
      if (!r?.lastRunAt) return null;
      return { domain: r.domain, brand: r.brand, affiliateLink: r.affiliateLink, platform: r.platform, currency: r.currency, market: r.market,
        brandType: r.brandType, logo: r.logo, about: r.about, categories: r.categories, evidence: r.evidence, notes: r.notes };
    },
    async saveBrand(b) {
      const v = { ...b, lastRunAt: new Date() };
      await db.insert(t.brands).values(v).onConflictDoUpdate({ target: t.brands.domain, set: v });
    },
    async saveCandidates(runId, domain, cands, dropped) {
      const rows = [...cands.map(c => ({ runId, domain, ...candCols(c), dropped: null as string | null })),
        ...dropped.map(d => ({ runId, domain, ...candCols(d.c), dropped: d.reason }))];
      if (rows.length) await db.insert(t.candidates).values(rows);
    },
    async saveVerifications(runId, domain, checks) {
      for (const k of checks) {
        const [cand] = await db.select({ id: t.candidates.id }).from(t.candidates)
          .where(and(eq(t.candidates.runId, runId), eq(t.candidates.domain, domain), eq(sql`upper(${t.candidates.code})`, k.code.toUpperCase())))
          .orderBy(desc(t.candidates.id)).limit(1);
        if (!cand) continue;
        await db.insert(t.verifications).values({ candidateId: cand.id, method: k.method, result: k.result, currency: k.currency ?? null,
          cartTotalBefore: k.totalBefore ?? null, cartTotalAfter: k.totalAfter ?? null,
          message: [k.reason, k.message].filter(Boolean).join(": ") || null });
      }
    },
    async queueBrowserJobs(runId, domain, codes) {
      for (const code of codes) {
        const [cand] = await db.select({ id: t.candidates.id }).from(t.candidates)
          .where(and(eq(t.candidates.runId, runId), eq(t.candidates.domain, domain), eq(sql`upper(${t.candidates.code})`, code.toUpperCase())))
          .orderBy(desc(t.candidates.id)).limit(1);
        if (cand) await db.insert(t.browserJobs).values({ candidateId: cand.id, domain, code });
      }
    },
    async saveOffers(domain, offers, threshold) {
      await db.delete(t.offerScores).where(sql`${t.offerScores.offerId} in (select id from offers where domain = ${domain})`);
      await db.delete(t.offers).where(eq(t.offers.domain, domain));
      for (const o of offers) {
        const [row] = await db.insert(t.offers).values({ domain, ...candCols(o), title: o.title, exclusive: o.exclusive, score: o.score,
          published: o.published }).returning({ id: t.offers.id });
        await db.insert(t.offerScores).values({ offerId: row!.id, score: o.score, threshold, published: o.published });
      }
    },
  };
}

/** Store trong bộ nhớ: không nhớ gì giữa các lần chạy, mọi trang coi như đổi. */
export function memoryStore(seed: { exclusive?: Record<string, Candidate[]> } = {}): Store & { saved: Record<string, unknown[]> } {
  const saved: Record<string, unknown[]> = { brands: [], offers: [], candidates: [] };
  const hashes = new Map<string, string>();
  const last = new Map<string, Candidate[]>();
  return {
    saved,
    async startRun() {}, async finishRun() {},
    async changedPages(_d, pages) {
      const ch = pages.filter(p => hashes.get(p.url) !== p.sha256);
      for (const p of pages) hashes.set(p.url, p.sha256);
      return ch;
    },
    async lastCandidates(d) { return last.get(d) ?? []; },
    async exclusiveCodes(d) { return seed.exclusive?.[d] ?? []; },
    async getBrand(d) { return (saved.brands as BrandRow[]).findLast(b => b.domain === d) ?? null; },
    async saveBrand(b) { saved.brands!.push(b); },
    async saveCandidates(_r, d, cands) { last.set(d, cands); saved.candidates!.push(...cands); },
    async saveVerifications(_r, _d, checks) { (saved.verifications ??= []).push(...checks); },
    async queueBrowserJobs(_r, domain, codes) { (saved.browserJobs ??= []).push(...codes.map(code => ({ domain, code }))); },
    async saveOffers(_d, offers) { saved.offers!.push(...offers); },
  };
}
