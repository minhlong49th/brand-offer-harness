import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Candidate, Offer } from "../schema.js";
import type { Page } from "../pipeline/collect-pages.js";
import * as t from "./schema.js";
import type { CodeCheck } from "../pipeline/verify/types.js";
import { createHash } from "node:crypto";
import { offerKey } from "../pipeline/score.js";

/** Offer kèm thông tin chấm điểm và lý do duyệt, trước khi áp quyết định của Long. */
export type ScoredOffer = Offer & { published: boolean; parts: Record<string, number>; reviewReasons: string[] };
/** Kết quả sau khi áp quyết định của Long: approve thì đăng với giá trị Long sửa, reject thì giữ lại tới khi trang nguồn đổi. */
export interface SavedOffers { published: Offer[]; held: Offer[]; approved: number; rejected: number }

/** JSON có khóa đã sắp, vì jsonb của Postgres đổi thứ tự khóa. */
const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x);

export type Db = PgDatabase<PgQueryResultHKT, typeof t>;

export interface BrandRow {
  domain: string; brand: string; affiliateLink: string; platform: string; currency: string | null; market: string | null;
  brandType: string | null; logo: string | null; about: string | null; categories: string[];
  evidence: Record<string, unknown>; notes: string[];
  needsReview?: boolean; reviewReasons?: string[]; reviewed?: boolean;
}

/** Chỗ lưu dùng chung cho pipeline. Bản Postgres ghi thật; bản bộ nhớ cho CLI chạy thử và test. */
export interface Store {
  startRun(id: string, inputCount: number): Promise<void>;
  finishRun(id: string, status: "done" | "failed", costUsd: number): Promise<void>;
  /** Trả các trang có sha256 khác lần trước (hoặc mới). Chỉ đọc: hash mới được ghi bằng savePageHashes. */
  changedPages(domain: string, pages: Page[]): Promise<Page[]>;
  /**
   * Ghi sha256 của các trang. Gọi sau khi đã trích offer và lưu ứng viên xong, để một lần trích lỗi (model 429, hết lượt gọi)
   * không làm lần sau tưởng trang không đổi rồi dùng lại ứng viên rỗng.
   */
  savePageHashes(domain: string, pages: Page[]): Promise<void>;
  lastCandidates(domain: string): Promise<Candidate[]>;
  exclusiveCodes(domain: string): Promise<Candidate[]>;
  /** Brand đã chạy trước đó (đã có trong DB), hoặc null. */
  getBrand(domain: string): Promise<BrandRow | null>;
  saveBrand(b: BrandRow): Promise<void>;
  saveCandidates(runId: string, domain: string, cands: Candidate[], dropped: { c: Candidate; reason: string }[]): Promise<void>;
  saveVerifications(runId: string, domain: string, checks: CodeCheck[]): Promise<void>;
  queueBrowserJobs(runId: string, domain: string, codes: string[]): Promise<void>;
  /** keepMissing: không tắt offer cũ vắng mặt ở lần này (dùng khi trang chủ bị chặn). */
  saveOffers(runId: string, domain: string, offers: ScoredOffer[], threshold: number, opts?: { keepMissing?: boolean }): Promise<SavedOffers>;
  /** Ghi vào threshold_history khi publish_threshold hoặc trọng số trong harness.yaml khác lần ghi trước. */
  noteScoring(threshold: number, scoring: Record<string, unknown>): Promise<boolean>;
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
      return pages.filter(p => byUrl.get(p.url) !== p.sha256);
    },
    async savePageHashes(domain, pages) {
      for (const p of pages) {
        await db.insert(t.pages).values({ domain, url: p.url, kind: p.kind, sha256: p.sha256 })
          .onConflictDoUpdate({ target: t.pages.url, set: { sha256: p.sha256, kind: p.kind, fetchedAt: new Date() } });
      }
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
        brandType: r.brandType, logo: r.logo, about: r.about, categories: r.categories, evidence: r.evidence, notes: r.notes,
        needsReview: r.needsReview, reviewReasons: r.reviewReasons, reviewed: r.reviewed };
    },
    async saveBrand(b) {
      const [old] = await db.select().from(t.brands).where(eq(t.brands.domain, b.domain));
      const v = { ...b, lastRunAt: new Date() };
      // Brand Long đã duyệt: giữ giá trị Long sửa, chỉ cập nhật phần harness tự đo.
      const set = old?.reviewed
        ? { platform: b.platform, currency: b.currency, evidence: b.evidence, notes: b.notes, lastRunAt: v.lastRunAt, needsReview: false, reviewReasons: [] }
        : v;
      await db.insert(t.brands).values(v).onConflictDoUpdate({ target: t.brands.domain, set });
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
    async saveOffers(runId, domain, offers, threshold, opts = {}) {
      const now = new Date();
      const existing = await db.select().from(t.offers).where(eq(t.offers.domain, domain));
      const byKey = new Map(existing.map(r => [r.offerKey, r] as const));
      const shaByUrl = new Map((await db.select().from(t.pages).where(eq(t.pages.domain, domain))).map(p => [p.url, p.sha256] as const));
      const out: SavedOffers = { published: [], held: [], approved: 0, rejected: 0 };
      const seen = new Set<string>();
      for (const o of offers) {
        const key = offerKey(o);
        if (seen.has(key)) continue;
        seen.add(key);
        const src = shaByUrl.get(o.evidence.url) ?? createHash("sha256").update(`${o.evidence.url}\n${o.evidence.quote}`).digest("hex");
        const ex = byKey.get(key);
        let decision = ex?.decision ?? null;
        if (decision === "reject" && ex!.decidedSourceSha && ex!.decidedSourceSha !== src) decision = null;   // trang nguồn đổi: duyệt lại
        const published = decision === "approve" ? true : decision === "reject" ? false : o.published;
        const needsReview = decision ? false : o.reviewReasons.length > 0;
        const harness = { ...candCols(o), title: o.title, exclusive: o.exclusive };
        let final: Offer = o;
        let id: number;
        if (ex) {
          // approve: giữ giá trị Long sửa trong NocoDB; chỉ cập nhật bằng chứng, điểm và trạng thái thử giỏ.
          const keep = decision === "approve";
          await db.update(t.offers).set({ ...(keep ? { evidence: o.evidence, status: o.status } : harness), score: o.score, published, active: true,
            needsReview, reviewReasons: o.reviewReasons, sourceSha: src, updatedAt: now,
            ...(decision === null && ex.decision ? { decision: null, decidedAt: null, decidedSourceSha: null } : {}) }).where(eq(t.offers.id, ex.id));
          id = ex.id;
          if (keep) final = { ...o, title: ex.title, code: ex.code, discount_type: ex.discountType as Offer["discount_type"], value: ex.value,
            min_order: ex.minOrder, ends: ex.ends, target_url: ex.targetUrl, exclusive: ex.exclusive };
          if (ex.decision && ex.decidedAt) {
            const [had] = await db.select({ id: t.offerOutcomes.id }).from(t.offerOutcomes).where(and(eq(t.offerOutcomes.offerId, ex.id),
              eq(t.offerOutcomes.source, "long_review"), sql`${t.offerOutcomes.at} >= ${ex.decidedAt.toISOString()}`)).limit(1);
            if (!had) await db.insert(t.offerOutcomes).values({ offerId: ex.id, outcome: ex.decision === "approve" ? "works" : "broken", source: "long_review" });
          }
          if (ex.published && (o.status === "cart_ok" || o.status === "cart_failed"))
            await db.insert(t.offerOutcomes).values({ offerId: ex.id, outcome: o.status === "cart_ok" ? "works" : "broken", source: "cart_recheck" });
        } else {
          const [row] = await db.insert(t.offers).values({ domain, ...harness, score: o.score, published, offerKey: key, active: true,
            needsReview, reviewReasons: o.reviewReasons, sourceSha: src }).returning({ id: t.offers.id });
          id = row!.id;
        }
        if (decision === "approve") out.approved++;
        if (decision === "reject") out.rejected++;
        await db.insert(t.offerScores).values({ offerId: id, runId, score: o.score, parts: o.parts, source: o.source, verifyStatus: o.status, threshold, published });
        (published ? out.published : out.held).push(final);
      }
      for (const ex of existing) {
        if (opts.keepMissing || seen.has(ex.offerKey) || !ex.active) continue;
        await db.update(t.offers).set({ active: false, published: false, updatedAt: now }).where(eq(t.offers.id, ex.id));
        if (ex.published) await db.insert(t.offerOutcomes).values({ offerId: ex.id, outcome: "gone", source: "gone_from_source" });
      }
      return out;
    },
    async noteScoring(threshold, scoring) {
      const [last] = await db.select().from(t.thresholdHistory).orderBy(desc(t.thresholdHistory.id)).limit(1);
      if (last && Math.abs(last.threshold - threshold) < 1e-9 && stable(last.scoring) === stable(scoring)) return false;
      await db.insert(t.thresholdHistory).values({ oldThreshold: last?.threshold ?? null, threshold, scoring,
        reason: last ? "harness.yaml changed" : "first run", decidedBy: "long" });
      return true;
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
    async changedPages(_d, pages) { return pages.filter(p => hashes.get(p.url) !== p.sha256); },
    async savePageHashes(_d, pages) { for (const p of pages) hashes.set(p.url, p.sha256); },
    async lastCandidates(d) { return last.get(d) ?? []; },
    async exclusiveCodes(d) { return seed.exclusive?.[d] ?? []; },
    async getBrand(d) { return (saved.brands as BrandRow[]).findLast(b => b.domain === d) ?? null; },
    async saveBrand(b) { saved.brands!.push(b); },
    async saveCandidates(_r, d, cands) { last.set(d, cands); saved.candidates!.push(...cands); },
    async saveVerifications(_r, _d, checks) { (saved.verifications ??= []).push(...checks); },
    async queueBrowserJobs(_r, domain, codes) { (saved.browserJobs ??= []).push(...codes.map(code => ({ domain, code }))); },
    async saveOffers(_r, _d, offers) {
      saved.offers!.push(...offers);
      return { published: offers.filter(o => o.published), held: offers.filter(o => !o.published), approved: 0, rejected: 0 };
    },
    async noteScoring() { return false; },
  };
}
