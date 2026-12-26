import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../src/db/schema.js";
import type { Db } from "../src/db/store.js";

/** Postgres trong bộ nhớ đã chạy migration, cho test. */
export async function testDb(): Promise<{ db: Db; pg: PGlite }> {
  const pg = new PGlite();
  for (const f of readdirSync("drizzle").filter(f => f.endsWith(".sql")).sort()) {
    for (const stmt of readFileSync(`drizzle/${f}`, "utf8").split("--> statement-breakpoint")) if (stmt.trim()) await pg.exec(stmt);
  }
  return { db: drizzle(pg, { schema }) as unknown as Db, pg };
}
