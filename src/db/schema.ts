import { sql } from "drizzle-orm";
import { boolean, date, index, integer, jsonb, numeric, pgTable, real, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const runs = pgTable("runs", {
  id: text("id").primaryKey(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  inputCount: integer("input_count").notNull().default(0),
  status: text("status").notNull().default("running"), // running | done | failed
  costUsd: numeric("cost_usd", { precision: 10, scale: 4 }).notNull().default("0"),
  source: text("source").notNull().default("cli"),   // cli | n8n | mcp
});

// Một dòng cho mỗi link trong một lần chạy qua hàng đợi (C8), để biết run xong chưa và không chạy trùng.
export const runItems = pgTable("run_items", {
  id: serial("id").primaryKey(),
  runId: text("run_id").notNull().references(() => runs.id),
  link: text("link").notNull(),
  status: text("status").notNull().default("queued"),   // queued | running | done | failed
  published: integer("published").notNull().default(0),
  needsReview: boolean("needs_review").notNull().default(false),
  costUsd: numeric("cost_usd", { precision: 10, scale: 6 }).notNull().default("0"),
  result: jsonb("result").$type<Record<string, unknown>>(),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, t => [uniqueIndex("run_items_run_link_idx").on(t.runId, t.link), index("run_items_run_idx").on(t.runId)]);

// Long thêm brand mới ở đây trong NocoDB: affiliate_link, ghi chú, bật hoặc tắt. n8n đọc bảng này để chọn link cần chạy.
export const brandInputs = pgTable("brand_inputs", {
  id: serial("id").primaryKey(),
  affiliateLink: text("affiliate_link").notNull(),
  note: text("note"),
  enabled: boolean("enabled").notNull().default(true),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("brand_inputs_link_idx").on(t.affiliateLink)]);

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
  // Hàng duyệt (C7): Long sửa market, brand_type, categories, about, logo trong NocoDB rồi đặt reviewed = true; lần chạy sau giữ giá trị đó.
  needsReview: boolean("needs_review").notNull().default(false),
  reviewReasons: jsonb("review_reasons").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  reviewed: boolean("reviewed").notNull().default(false),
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
  // Một dòng cho mỗi offer của brand qua mọi lần chạy, để quyết định của Long trong NocoDB không mất.
  offerKey: text("offer_key").notNull(),
  active: boolean("active").notNull().default(true),        // còn thấy ở lần chạy gần nhất
  needsReview: boolean("needs_review").notNull().default(false),
  reviewReasons: jsonb("review_reasons").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  decision: text("decision"),                                // approve | reject, Long đặt trong NocoDB
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decidedSourceSha: text("decided_source_sha"),              // reject giữ tới khi trang nguồn đổi
  sourceSha: text("source_sha"),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("offers_domain_idx").on(t.domain), uniqueIndex("offers_domain_key_idx").on(t.domain, t.offerKey)]);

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
  runId: text("run_id"),
  score: real("score").notNull(),
  parts: jsonb("parts").$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
  source: text("source"),
  verifyStatus: text("verify_status"),
  threshold: real("threshold").notNull(),
  published: boolean("published").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const offerOutcomes = pgTable("offer_outcomes", {
  id: serial("id").primaryKey(),
  offerId: integer("offer_id").notNull().references(() => offers.id),
  outcome: text("outcome").notNull(), // works | broken | gone
  source: text("source").notNull(), // cart_recheck | long_review | gone_from_source | aggregator_report
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const thresholdHistory = pgTable("threshold_history", {
  id: serial("id").primaryKey(),
  oldThreshold: real("old_threshold"),
  threshold: real("threshold").notNull(),
  scoring: jsonb("scoring").$type<Record<string, unknown>>(),
  reason: text("reason").notNull(),
  decidedBy: text("decided_by").notNull().default("long"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

// Brand của database dev (tháng 12/2026) chụp lại một lần khi production bắt đầu (Long chọn 01/01/2027). Worker dùng lại
// brand "pending" ở lần đầu production gặp link đó: kiểm lại offer, đạt thì không chạy lại từ đầu. Hết "pending" là thôi tra cứu.
export const devReuse = pgTable("dev_reuse", {
  link: text("link").primaryKey(),
  domain: text("domain").notNull(),
  brand: jsonb("brand").$type<Record<string, unknown>>().notNull(),
  offers: jsonb("offers").$type<Record<string, unknown>[]>().notNull().default(sql`'[]'::jsonb`),
  status: text("status").notNull().default("pending"), // pending | checking | reused | rerun | skipped
  reasons: jsonb("reasons").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  runId: text("run_id"),
  offersKept: integer("offers_kept"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
});
