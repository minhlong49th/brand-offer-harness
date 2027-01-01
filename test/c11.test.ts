import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cfg } from "../src/config.js";
import * as t from "../src/db/schema.js";
import { makeMcpHttp, makeMcpServer } from "../src/mcp.js";
import { testDb } from "./helpers-db.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

function fakeQueue() {
  const added: string[] = [];
  return { added, q: { addBulk: async (jobs: { data: { link: string } }[]) => { added.push(...jobs.map(j => j.data.link)); return []; } } as never };
}
async function connect(db: never, q: never) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await makeMcpServer({ db, queue: q }).connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  return client;
}
const body = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);

describe("MCP server", () => {
  it("queues links, reads run status and brands, and enforces the per-call and daily limits", async () => {
    const { db, pg } = await testDb();
    const { added, q } = fakeQueue();
    const c = await connect(db as never, q);
    const tools = (await c.listTools()).tools.map(x => x.name).sort();
    expect(tools).toEqual(["analytics", "cleanup_temp", "describe_tables", "export", "get_brand", "get_run", "get_run_file", "get_verify", "list_review", "research_brand", "run_batch", "verify_offers"]);

    const r = body(await c.callTool({ name: "research_brand", arguments: { link: "https://a.com/?sca_ref=1" } }));
    expect(added).toEqual(["https://a.com/?sca_ref=1"]);
    const s = body(await c.callTool({ name: "get_run", arguments: { run_id: r.run_id } }));
    expect(s).toMatchObject({ total: 1, queued: 1, status: "running" });

    const many = Array.from({ length: 51 }, (_, i) => `https://b${i}.com/`);
    const tooMany = await c.callTool({ name: "run_batch", arguments: { links: many } });
    expect(tooMany.isError).toBe(true);
    for (let i = 0; i < 3; i++) expect((await c.callTool({ name: "run_batch", arguments: { links: many.slice(0, 50).map(l => `${l}?r=${i}`) } })).isError).toBeFalsy();
    const over = await c.callTool({ name: "run_batch", arguments: { links: many.slice(0, 50).map(l => `${l}?r=9`) } });   // 151 + 50 > 200
    expect(over.isError).toBe(true);
    expect((over.content as { text: string }[])[0]!.text).toMatch(/Daily MCP limit is 200/);

    await db.insert(t.brands).values({ domain: "a.com", brand: "A", affiliateLink: "https://a.com/", market: "US", brandType: "dtc" });
    await db.insert(t.offers).values({ domain: "a.com", kind: "code", code: "A10", discountType: "percent", value: 10, source: "brand_site",
      evidence: { url: "u", quote: "q", fetched_at: "" }, status: "cart_ok", title: "10% Off", score: 1, published: true, offerKey: "k" });
    const b = body(await c.callTool({ name: "get_brand", arguments: { domain: "www.a.com" } }));
    expect(b).toMatchObject({ brand: "A", market: "US", offers: [{ code: "A10" }] });
    expect((await c.callTool({ name: "export", arguments: { run_id: r.run_id } })).isError).toBe(true);
    const rows = await db.select().from(t.runs).where(eq(t.runs.source, "mcp"));
    expect(rows).toHaveLength(4);
    await c.close(); await pg.close();
  }, 30000);

  it("returns the text of a finished run's files and refuses unknown names, missing files and oversized files", async () => {
    const { db, pg } = await testDb();
    const out = mkdtempSync(join(tmpdir(), "mcp-files-"));
    const queue = cfg().queue as { out_dir: string };
    const old = queue.out_dir;
    queue.out_dir = out;
    try {
      mkdirSync(join(out, "run-1"));
      writeFileSync(join(out, "run-1", "offers.csv"), "brand,market\nA,US\n");
      writeFileSync(join(out, "run-1", "results.json"), "x".repeat(3_000_001));
      const c = await connect(db as never, fakeQueue().q);
      const ok = await c.callTool({ name: "get_run_file", arguments: { run_id: "run-1", name: "offers.csv" } });
      expect(ok.isError).toBeFalsy();
      expect((ok.content as { text: string }[])[0]!.text).toBe("brand,market\nA,US\n");
      const missing = await c.callTool({ name: "get_run_file", arguments: { run_id: "run-1", name: "review.md" } });
      expect(missing.isError).toBe(true);
      const big = await c.callTool({ name: "get_run_file", arguments: { run_id: "run-1", name: "results.json" } });
      expect(big.isError).toBe(true);
      expect((big.content as { text: string }[])[0]!.text).toMatch(/over the 3000000 byte limit/);
      // Tham số sai schema: tuỳ bản SDK là kết quả isError hoặc lỗi ném ra; cả hai đều là từ chối.
      const refused = (args: Record<string, string>) => c.callTool({ name: "get_run_file", arguments: args }).then(r => r.isError === true, () => true);
      expect(await refused({ run_id: "run-1", name: "../../etc/passwd" })).toBe(true);
      expect(await refused({ run_id: "../run-1", name: "offers.csv" })).toBe(true);
      await c.close();
    } finally {
      queue.out_dir = old;
      await pg.close();
    }
  }, 30000);

  it("refuses HTTP calls without the MCP token", async () => {
    const { db, pg } = await testDb();
    const app = makeMcpHttp({ db, queue: fakeQueue().q, token: "mcp-token-0123456789" });
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    expect((await app.request("/mcp", { method: "POST", headers, body: JSON.stringify(init) })).status).toBe(401);
    const ok = await app.request("/mcp", { method: "POST", headers: { ...headers, authorization: "Bearer mcp-token-0123456789" }, body: JSON.stringify(init) });
    expect(ok.status).toBe(200);
    expect(JSON.stringify(await ok.json())).toContain("brand-offer-harness");
    expect(() => makeMcpHttp({ db, queue: fakeQueue().q, token: "short" })).toThrow();
    await pg.close();
  }, 30000);
});
