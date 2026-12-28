import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeMcpServer } from "../src/mcp.js";
import { verifyText } from "../src/verify-list/index.js";
import { store } from "./fake-store-list.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";
const body = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);

async function connect() {
  const out = mkdtempSync(join(tmpdir(), "mv-"));
  const verify: typeof verifyText = (csv, o) => verifyText(csv, { ...o, outDir: join(out, "v"), log: o?.log });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await makeMcpServer({ db: {} as never, queue: {} as never, verify, verifyFetcher: store() }).connect(a);
  const c = new Client({ name: "t", version: "1" });
  await c.connect(b);
  return c;
}

describe("MCP verify_offers", () => {
  it("verifies offers passed as objects in the background and reports per-offer results", async () => {
    const c = await connect();
    const start = body(await c.callTool({ name: "verify_offers", arguments: { offers: [
      { domain: "shop.com", code: "SAVE10", value: 10 },
      { domain: "shop.com", code: "NOPE" },
      { domain: "shop.com", type: "deal", link: "https://shop.com/collections/sale", discount: "20%" },
    ] } }));
    expect(start).toMatchObject({ offers: 3, stores: 1 });
    let j: any;
    for (let i = 0; i < 50; i++) {
      j = body(await c.callTool({ name: "get_verify", arguments: { verify_id: start.verify_id } }));
      if (j.status !== "running") break;
      await new Promise(r => setTimeout(r, 20));
    }
    expect(j.status).toBe("done");
    expect(j.results.map((r: any) => [r.code, r.status])).toEqual([["SAVE10", "valid"], ["NOPE", "invalid"], [null, "valid"]]);
    expect(j.counts).toEqual({ valid: 2, invalid: 1 });
    await c.close();
  });

  it("accepts csv text and refuses an empty or oversized list", async () => {
    const c = await connect();
    expect((await c.callTool({ name: "verify_offers", arguments: {} })).isError).toBe(true);
    const big = "domain,code\n" + Array.from({ length: 201 }, (_, i) => `shop.com,C${i}`).join("\n");
    const r = await c.callTool({ name: "verify_offers", arguments: { csv: big } });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0]!.text).toMatch(/At most 200 offers/);
    expect((await c.callTool({ name: "get_verify", arguments: { verify_id: "nope" } })).isError).toBe(true);
    await c.close();
  });
});
