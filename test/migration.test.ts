import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const TABLES = ["runs", "brands", "pages", "candidates", "verifications", "offers", "llm_calls", "exclusive_codes",
  "browser_jobs", "offer_scores", "offer_outcomes", "threshold_history"];

describe("drizzle migration", () => {
  it("creates every table in an empty Postgres", async () => {
    const db = new PGlite();
    for (const f of readdirSync("drizzle").filter(f => f.endsWith(".sql")).sort()) {
      for (const stmt of readFileSync(`drizzle/${f}`, "utf8").split("--> statement-breakpoint")) {
        if (stmt.trim()) await db.exec(stmt);
      }
    }
    const { rows } = await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public'");
    expect(rows.map(r => r.table_name).sort()).toEqual([...TABLES].sort());
    await db.close();
  }, 30000);
});
