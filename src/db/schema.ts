import { sql } from "drizzle-orm";
import { boolean, date, index, integer, jsonb, numeric, pgTable, real, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const runs = pgTable("runs", {
  id: text("id").primaryKey(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  inputCount: integer("input_count").notNull().default(0),
  status: text("status").notNull().default("running"), // running | done | failed
  costUsd: numeric("cost_usd", { precision: 10, scale: 4 }).notNull().default("0"),
});

export const brands = pgTable("brands", {
  domain: text("domain").primaryKey(),
  brand: text("brand").notNull(),
  affiliateLink: text("affiliate_link").notNull(),
  platform: text("platform").notNull().default("other"),
  currency: text("currency"),
  market: text("market"),
  brandType: text("brand_type"),
  logo: text("logo"),
  about: text("about"),
  categories: jsonb("categories").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  notes: jsonb("notes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
});

export const pages = pgTable("pages", {
  id: serial("id").primaryKey(),
  domain: text("domain").notNull(),
  url: text("url").notNull(),
  kind: text("kind").notNull(), // home | sale | shipping | policy | other
  sha256: text("sha256").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("pages_url_idx").on(t.url), index("pages_domain_idx").on(t.domain)]);

const candidateCols = {
  kind: text("kind").notNull(),
  code: text("code"),
  discountType: text("discount_type").notNull(),
  value: real("value"),
  minOrder: real("min_order"),
  product: text("product"),
  firstOrderOnly: boolean("first_order_only").notNull().default(false),
  ends: date("ends"),
  targetUrl: text("target_url"),
  source: text("source").notNull(),
  evidence: jsonb("evidence").$type<{ url: string; quote: string; fetched_at: string }>().notNull(),
  status: text("status").notNull(),
};

export const candidates = pgTable("candidates", {
  id: serial("id").primaryKey(),
  runId: text("run_id").notNull().references(() => runs.id),
  domain: text("domain").notNull(),
  ...candidateCols,
  dropped: text("dropped"), // lý do bị loại, null nếu còn
}, t => [index("candidates_run_domain_idx").on(t.runId, t.domain)]);

export const verifications = pgTable("verifications", {
  id: serial("id").primaryKey(),
  candidateId: integer("candidate_id").notNull().references(() => candidates.id),
  method: text("method").notNull(), // shopify_cart | woo_store_api | playwright | browser_agent | manual
  result: text("result").notNull(), // cart_ok | cart_failed | unverifiable | coupons_disabled
  currency: text("currency"),
  cartTotalBefore: integer("cart_total_before"),
  cartTotalAfter: integer("cart_total_after"),
  message: text("message"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const offers = pgTable("offers", {
  id: serial("id").primaryKey(),
  domain: text("domain").notNull(),
  ...candidateCols,
  title: text("title").notNull(),
  exclusive: boolean("exclusive").notNull().default(false),
  score: real("score").notNull(),
  published: boolean("published").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("offers_domain_idx").on(t.domain)]);

export const llmCalls = pgTable("llm_calls", {
  id: serial("id").primaryKey(),
  runId: text("run_id").notNull(),
  domain: text("domain").notNull(),
  step: text("step").notNull(),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull(),
  outputTokens: integer("output_tokens").notNull(),
  costUsd: numeric("cost_usd", { precision: 10, scale: 6 }).notNull(),
  ms: integer("ms").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const exclusiveCodes = pgTable("exclusive_codes", {
  id: serial("id").primaryKey(),
  domain: text("domain").notNull(),
  code: text("code").notNull(),
  discountType: text("discount_type").notNull(),
  value: real("value"),
  minOrder: real("min_order"),
  ends: date("ends"),
  note: text("note"),
  addedBy: text("added_by").notNull().default("long"),
}, t => [uniqueIndex("exclusive_codes_domain_code_idx").on(t.domain, t.code)]);

export const browserJobs = pgTable("browser_jobs", {
  id: serial("id").primaryKey(),
  candidateId: integer("candidate_id").notNull().references(() => candidates.id),
  domain: text("domain").notNull(),
  code: text("code").notNull(),
  status: text("status").notNull().default("queued"), // queued | running | done | failed
  result: text("result"),
  screenshotNote: text("screenshot_note"),
});

// Theo dõi ngưỡng sau khi triển khai (mục điểm số trong spec)
export const offerScores = pgTable("offer_scores", {
  id: serial("id").primaryKey(),
  offerId: integer("offer_id").notNull().references(() => offers.id),
  score: real("score").notNull(),
  threshold: real("threshold").notNull(),
  published: boolean("published").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const offerOutcomes = pgTable("offer_outcomes", {
  id: serial("id").primaryKey(),
  offerId: integer("offer_id").notNull().references(() => offers.id),
  outcome: text("outcome").notNull(), // works | broken
  source: text("source").notNull(), // cart_recheck | long_review | gone_from_source | aggregator_report
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const thresholdHistory = pgTable("threshold_history", {
  id: serial("id").primaryKey(),
  threshold: real("threshold").notNull(),
  reason: text("reason").notNull(),
  decidedBy: text("decided_by").notNull().default("long"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});
