import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

const Hint = z.object({ enabled: z.boolean(), min_interval_s: z.number().positive().optional() });

export const HarnessConfig = z.object({
  concurrency: z.number().int().min(1).max(32),
  per_domain_rps: z.number().positive().max(2),
  http_timeout_ms: z.number().int().min(1000),
  /** Dung lượng tối đa của một response; trang lớn hơn bị dừng đọc, để một site không làm worker hết RAM. */
  max_body_bytes: z.number().int().min(100_000).default(5_000_000),
  user_agent: z.string().min(3),
  min_offers: z.number().int().min(1),
  price_deals: z.object({ enabled: z.boolean(), max_collections: z.number().int().min(0).max(20),
    collection_deals: z.number().int().min(0).max(5), product_deals: z.number().int().min(0).max(5),
    min_percent: z.number().min(1).max(90), min_amount: z.number().min(1).default(50) })
    .default({ enabled: true, max_collections: 10, collection_deals: 2, product_deals: 2, min_percent: 10, min_amount: 50 }),
  max_offers: z.number().int().min(1),
  max_codes: z.number().int().min(0),
  publish_threshold: z.number().min(0).max(1),
  scoring: z.object({
    source: z.object({ exclusive: z.number().min(0).max(1), brand_site: z.number().min(0).max(1), tenereteam: z.number().min(0).max(1),
      hotdeals: z.number().min(0).max(1), goodshop: z.number().min(0).max(1).default(0.35), slickdeals: z.number().min(0).max(1).default(0.30), simplycodes: z.number().min(0).max(1).default(0.40), topup: z.number().min(0).max(1) }),
    cart_ok_api: z.number().min(0).max(1),
    cart_ok_browser_agent: z.number().min(0).max(1),
    second_source: z.number().min(0).max(1),
    fresh: z.number().min(0).max(1),
    fresh_hours: z.number().positive(),
  }),
  recheck_days: z.number().int().min(1),
  skip_if_unchanged: z.boolean(),
  llm: z.object({ max_input_chars: z.number().int().min(1000), max_calls_per_brand: z.number().int().min(1),
    extract_passes: z.number().int().min(1).max(3).default(1),
    rate_limit_waits_s: z.array(z.number().min(0).max(600)).max(6).default([15, 45, 90]),
    /** Thời gian tối đa của một lượt gọi model (giây); agent tìm thêm được gấp ba. */
    timeout_s: z.number().int().min(10).max(900).default(120) }),
  topup: z.object({
    mode: z.enum(["bounded", "long_prompt", "off"]),
    max_tool_calls: z.number().int().min(1),
    max_search_queries: z.number().int().min(0),
    /** Giới hạn riêng cho prompt của Long: prompt đó tìm qua nhiều trang coupon nên cần nhiều bước hơn. */
    long_prompt: z.object({ max_tool_calls: z.number().int().min(1).max(60), max_search_queries: z.number().int().min(0).max(30),
      max_offers: z.number().int().min(1).max(30) }).default({ max_tool_calls: 30, max_search_queries: 12, max_offers: 15 }),
  }),
  hints: z.record(z.string(), Hint),
  verify: z.object({
    enabled: z.boolean(),
    playwright_fallback: z.boolean(),
    max_codes_per_brand: z.number().int().min(1).max(5),
    // Khi ít nhất một nửa số mã cần thử đến từ SimplyCodes, thử tới số này (Long chọn 30/12: mã SimplyCodes áp được 57%).
    max_codes_per_brand_simplycodes: z.number().int().min(1).max(10).default(10),
    localize: z.boolean(),
    clear_retry: z.object({ after_min: z.number().positive(), max_tries: z.number().int().min(0) }),
  }),
  browser: z.object({
    engine: z.enum(["playwright", "remote_cdp"]),
    headless: z.boolean(),
    page_timeout_ms: z.number().int().min(5000),
    max_pages: z.number().int().min(1).max(8),
    brand_timeout_ms: z.number().int().min(10000),
    cdp_url: z.string().url().optional(),
  }),
  queue: z.object({
    brand_concurrency: z.number().int().min(1).max(32),
    verify_concurrency: z.number().int().min(1).max(8),
    attempts: z.number().int().min(1).max(10),
    backoff_min: z.number().positive(),
    max_links_per_job: z.number().int().min(1),
    out_dir: z.string().min(1),
  }),
  mcp: z.object({ max_links_per_call: z.number().int().min(1).max(500), max_links_per_day: z.number().int().min(1), max_verify_per_call: z.number().int().min(1).max(2000).default(200) }),
  threshold_tracking: z.object({
    target_precision: z.number().min(0).max(1),
    min_outcomes_for_change: z.number().int().min(1),
    min_weeks_for_change: z.number().int().min(1),
    bucket_size: z.number().positive().max(0.5),
  }),
}).refine(c => c.max_codes <= c.max_offers, { message: "max_codes must be <= max_offers" })
  .refine(c => c.min_offers <= c.max_offers, { message: "min_offers must be <= max_offers" });

export type HarnessConfig = z.infer<typeof HarnessConfig>;

export const BASE_CONFIG = "config/harness.yaml";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Ghép file local lên file gốc: object ghép từng khóa, giá trị khác (kể cả mảng) thì file local thắng. */
export function mergeConfig(base: unknown, over: unknown): unknown {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = mergeConfig(base[k], v);
  return out;
}

/**
 * Đọc config. Khi HARNESS_CONFIG trỏ tới file khác config/harness.yaml (ví dụ harness.local.yaml),
 * file đó chỉ cần ghi các giá trị muốn đổi; phần còn lại lấy từ config/harness.yaml.
 */
export function loadConfig(path = process.env.HARNESS_CONFIG ?? BASE_CONFIG): HarnessConfig {
  let raw: unknown = parse(readFileSync(path, "utf8"));
  if (resolve(path) !== resolve(BASE_CONFIG) && existsSync(BASE_CONFIG)) {
    raw = mergeConfig(parse(readFileSync(BASE_CONFIG, "utf8")), raw ?? {});
  }
  const res = HarnessConfig.safeParse(raw);
  if (!res.success) {
    throw new Error(`Invalid ${path}: ${res.error.issues.map(i => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  return res.data;
}

let cached: HarnessConfig | undefined;
export const cfg = (): HarnessConfig => (cached ??= loadConfig());
/** Cho test: đọc lại harness.yaml ở lần gọi cfg() kế tiếp. */
export const _resetConfig = () => { cached = undefined; };
