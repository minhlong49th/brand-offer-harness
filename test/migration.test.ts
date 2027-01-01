import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const TABLES = ["runs", "brands", "pages", "candidates", "verifications", "offers", "llm_calls", "exclusive_codes",
  "browser_jobs", "offer_scores", "offer_outcomes", "threshold_history", "run_items", "brand_inputs", "dev_reuse"];
const VIEWS = ["v_review_offers", "v_offer_outcomes_scored"];

describe("drizzle migration", () => {
  it("creates every table in an empty Postgres", async () => {
    const db = new PGlite();
    for (const f of readdirSync("drizzle").filter(f => f.endsWith(".sql")).sort()) {
      for (const stmt of readFileSync(`drizzle/${f}`, "utf8").split("--> statement-breakpoint")) {
        if (stmt.trim()) await db.exec(stmt);
      }
    }
    const { rows } = await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'");
    expect(rows.map(r => r.table_name).sort()).toEqual([...TABLES].sort());
    const views = await db.query<{ table_name: string }>("select table_name from information_schema.views where table_schema = 'public'");
    expect(views.rows.map(r => r.table_name).sort()).toEqual([...VIEWS].sort());
    await db.close();
  }, 30000);
});
