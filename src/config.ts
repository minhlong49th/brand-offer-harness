import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

const Hint = z.object({ enabled: z.boolean(), min_interval_s: z.number().positive().optional() });

export const HarnessConfig = z.object({
  concurrency: z.number().int().min(1).max(32),
  per_domain_rps: z.number().positive().max(2),
  http_timeout_ms: z.number().int().min(1000),
  user_agent: z.string().min(3),
  min_offers: z.number().int().min(1),
  max_offers: z.number().int().min(1),
  max_codes: z.number().int().min(0),
  publish_threshold: z.number().min(0).max(1),
  scoring: z.object({
    source: z.object({ exclusive: z.number().min(0).max(1), brand_site: z.number().min(0).max(1), tenereteam: z.number().min(0).max(1),
      hotdeals: z.number().min(0).max(1), topup: z.number().min(0).max(1) }),
    cart_ok_api: z.number().min(0).max(1),
    cart_ok_browser_agent: z.number().min(0).max(1),
    second_source: z.number().min(0).max(1),
    fresh: z.number().min(0).max(1),
    fresh_hours: z.number().positive(),
  }),
  recheck_days: z.number().int().min(1),
  skip_if_unchanged: z.boolean(),
  llm: z.object({ max_input_chars: z.number().int().min(1000), max_calls_per_brand: z.number().int().min(1) }),
  topup: z.object({
    mode: z.enum(["bounded", "long_prompt", "off"]),
    max_tool_calls: z.number().int().min(1),
    max_search_queries: z.number().int().min(0),
  }),
  hints: z.record(z.string(), Hint),
  verify: z.object({
    enabled: z.boolean(),
    playwright_fallback: z.boolean(),
    max_codes_per_brand: z.number().int().min(1).max(5),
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
  mcp: z.object({ max_links_per_call: z.number().int().min(1).max(500), max_links_per_day: z.number().int().min(1) }),
  threshold_tracking: z.object({
    target_precision: z.number().min(0).max(1),
    min_outcomes_for_change: z.number().int().min(1),
    min_weeks_for_change: z.number().int().min(1),
    bucket_size: z.number().positive().max(0.5),
  }),
}).refine(c => c.max_codes <= c.max_offers, { message: "max_codes must be <= max_offers" })
  .refine(c => c.min_offers <= c.max_offers, { message: "min_offers must be <= max_offers" });

export type HarnessConfig = z.infer<typeof HarnessConfig>;

export function loadConfig(path = process.env.HARNESS_CONFIG ?? "config/harness.yaml"): HarnessConfig {
  const raw = parse(readFileSync(path, "utf8"));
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
