import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareModels } from "../src/eval/compare-models.js";
import { runReport, stepOf } from "../src/export/run-report.js";
import type { BrandResult } from "../src/pipeline/run-brand.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";
const offer = (status: string, kind = "code") => ({ kind, code: kind === "code" ? "X" : null, status, source: "brand_site" }) as never;
const res = (p: Partial<BrandResult>): BrandResult => ({ link: "l", brand: { brand: "A" } as never, published: [], held: [], review: [], costUsd: 0.01, llmCalls: 4, ...p });

describe("run report", () => {
  it("counts brands, offers, cart tests, cost and errors by step", () => {
    const r = runReport([
      res({ published: [offer("cart_ok"), offer("brand_display", "deal"), offer("cart_ok")], review: ["about_failed: x", "tenereteam: HTTP 403, skipped"] }),
      res({ published: [offer("hint_only")], held: [offer("cart_failed")], review: ["about_failed: y", "only 1 offers published, need 3"] }),
      res({ brand: null, review: ["error: boom"], costUsd: 0 }),
    ]);
    expect(r.summary).toMatchObject({ brands: 3, done: 2, failed: 1, pct_brands_with_3_offers: 33, cart_ok: 2, cart_failed: 1, pct_codes_cart_tested: 75 });
    expect(r.summary.errors_by_step).toEqual({ about: 2, hint_site_blocked: 1, brand_failed: 1 });
    expect(stepOf("topup_failed: search not configured")).toBe("topup");
    expect(r.markdown).toMatch(/2\/3 xong/);
  });
});

describe("model comparison", () => {
  it("skips models whose endpoint or key is not set, without running anything", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-"));
    const file = join(dir, "models.json");
    writeFileSync(file, JSON.stringify({ models: [{ label: "nokey", base_url_env: "NOPE_URL", key_env: "NOPE_KEY", model: "m", price_in: 0, price_out: 0 }] }));
    const r = await compareModels(file);
    expect(r.rows).toEqual([{ label: "nokey", skipped: "missing NOPE_URL" }]);
    expect(r.markdown).toMatch(/bỏ qua: missing NOPE_URL/);
    rmSync(r.file.replace(/\/compare\.md$/, ""), { recursive: true, force: true });
  });
});
