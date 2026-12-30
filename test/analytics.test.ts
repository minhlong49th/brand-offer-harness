import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { runReport } from "../src/analytics/reports.js";
import { checkQuery } from "../src/analytics/sql-query.js";
import { makeMcpServer } from "../src/mcp.js";
import { testDb } from "./helpers-db.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";
const body = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);
const ev = `'{"url":"https://a.com","quote":"x","fetched_at":"2026-12-30"}'::jsonb`;

async function seeded() {
  const { db, pg } = await testDb();
  await pg.exec(`
    INSERT INTO runs (id, input_count, status, cost_usd) VALUES ('run-1', 2, 'done', 0.0024);
    INSERT INTO candidates (run_id, domain, kind, code, discount_type, source, evidence, status) VALUES
      ('run-1', 'a.com', 'code', 'SAVE10', 'percent', 'simplycodes', ${ev}, 'cart_ok'),
      ('run-1', 'a.com', 'code', 'OLD5', 'percent', 'simplycodes', ${ev}, 'cart_failed'),
      ('run-1', 'b.com', 'deal', NULL, 'percent', 'brand_site', ${ev}, 'brand_display');
    INSERT INTO verifications (candidate_id, method, result) VALUES (1, 'shopify_cart', 'cart_ok'), (2, 'shopify_cart', 'cart_failed');
    INSERT INTO brands (domain, brand, affiliate_link, review_reasons) VALUES
      ('a.com', 'A', 'https://a.com?ref=1', '["about_failed: first sentence lacks brand name"]'::jsonb),
      ('b.com', 'B', 'https://b.com?ref=1', '[]'::jsonb);
    INSERT INTO offers (domain, kind, code, discount_type, source, evidence, status, title, score, published, offer_key) VALUES
      ('a.com', 'code', 'SAVE10', 'percent', 'simplycodes', ${ev}, 'cart_ok', '10% Off', 0.8, true, 'k1');
    INSERT INTO offer_scores (offer_id, run_id, score, source, threshold, published) VALUES (1, 'run-1', 0.8, 'simplycodes', 0.6, true);
    INSERT INTO llm_calls (run_id, domain, step, model, input_tokens, output_tokens, cost_usd, ms) VALUES
      ('run-1', 'a.com', 'extract_offers', 'm', 3000, 400, 0.001, 900), ('run-1', 'b.com', 'about', 'm', 1000, 200, 0.0004, 500);
    INSERT INTO offer_outcomes (offer_id, outcome, source) VALUES (1, 'works', 'cart_recheck');
  `);
  return { db, pg };
}

describe("analytics reports", () => {
  it("counts candidates, cart tests and published offers per source", async () => {
    const { db, pg } = await seeded();
    const r = await runReport(db, "sources") as { sources: Record<string, unknown>[] };
    const sc = r.sources.find(s => s.source === "simplycodes")!;
    expect(sc).toMatchObject({ candidates: 2, codes: 2, cart_tests: 2, cart_ok: 1, cart_ok_pct: 50, offers_published: 1 });
    expect(r.sources.find(s => s.source === "brand_site")).toMatchObject({ candidates: 1, cart_tests: 0 });
    await pg.close();
  }, 30000);

  it("lists runs, model cost, short brands, review reasons and outcomes", async () => {
    const { db, pg } = await seeded();
    const runs = await runReport(db, "runs") as { runs: Record<string, unknown>[] };
    expect(runs.runs[0]).toMatchObject({ run_id: "run-1", candidates: 3, offers_published: 1, llm_calls: 2 });
    const cost = await runReport(db, "llm_cost") as { steps: Record<string, unknown>[] };
    expect(cost.steps[0]).toMatchObject({ step: "extract_offers", calls: 1, input_tokens: 3000 });
    const short = await runReport(db, "short_brands") as { brands: { domain: string }[] };
    expect(short.brands.map(b => b.domain).sort()).toEqual(["a.com", "b.com"]);
    const reasons = await runReport(db, "review_reasons") as { brands: Record<string, unknown>[] };
    expect(reasons.brands[0]).toMatchObject({ reason: "about_failed", brands: 1 });
    const out = await runReport(db, "outcomes") as { outcomes: Record<string, unknown>[] };
    expect(out.outcomes).toEqual([{ source: "cart_recheck", outcome: "works", n: 1 }]);
    const th = await runReport(db, "thresholds") as { ready: boolean; known_outcomes: number };
    expect(th.ready).toBe(false);
    await pg.close();
  }, 30000);
});

describe("sql_query guard", () => {
  it("allows one SELECT or WITH and refuses anything else", () => {
    expect(checkQuery("SELECT * FROM offers;")).toBeNull();
    expect(checkQuery("with x as (select 1) select * from x")).toBeNull();
    expect(checkQuery("select ';' as semi")).toBeNull();
    expect(checkQuery("DELETE FROM offers")).toMatch(/only SELECT/);
    expect(checkQuery("select 1; drop table offers")).toMatch(/one statement/);
    expect(checkQuery("  ")).toMatch(/empty/);
  });
});

describe("MCP analytics tools", () => {
  async function connect(roQuery?: (q: string) => Promise<{ rows: Record<string, unknown>[]; truncated: boolean }>) {
    const { db, pg } = await seeded();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await makeMcpServer({ db, queue: {} as never, ...(roQuery ? { roQuery } : {}) }).connect(a);
    const c = new Client({ name: "t", version: "1" });
    await c.connect(b);
    return { c, pg };
  }

  it("offers analytics and describe_tables, and sql_query only with a read-only connection", async () => {
    const { c, pg } = await connect();
    const names = (await c.listTools()).tools.map(t => t.name);
    expect(names).toEqual(expect.arrayContaining(["analytics", "describe_tables", "verify_offers", "get_verify", "get_run"]));
    expect(names).not.toContain("sql_query");
    const r = body(await c.callTool({ name: "analytics", arguments: { report: "sources", days: 7 } }));
    expect(r.days).toBe(7);
    const tables = body(await c.callTool({ name: "describe_tables", arguments: {} }));
    expect(tables.map((x: { table_name: string }) => x.table_name)).toContain("offers");
    await pg.close();
  }, 30000);

  it("passes sql_query to the read-only runner", async () => {
    const seen: string[] = [];
    const { c, pg } = await connect(async q => { seen.push(q); return { rows: [{ n: 1 }], truncated: false }; });
    const r = body(await c.callTool({ name: "sql_query", arguments: { query: "select count(*) as n from offers" } }));
    expect(r.rows).toEqual([{ n: 1 }]);
    expect(seen).toEqual(["select count(*) as n from offers"]);
    await pg.close();
  }, 30000);
});
