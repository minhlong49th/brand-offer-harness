import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as t from "../src/db/schema.js";
import { memoryStore } from "../src/db/store.js";
import type { Gateway } from "../src/llm/gateway.js";
import { assertAllowed, assertPublicHost, isPrivateIp, NotAllowedError } from "../src/net/allow.js";
import { BodyTooLargeError, capBody, get } from "../src/net/http.js";
import { _resetRobots } from "../src/net/robots.js";
import { _resetHintSpacing } from "../src/pipeline/hints/index.js";
import type { Fetcher } from "../src/pipeline/probe.js";
import { runBrand } from "../src/pipeline/run-brand.js";
import { allowedForTopup } from "../src/pipeline/topup-agent.js";
import { verifyWoo } from "../src/pipeline/verify/woocommerce.js";
import { jobId } from "../src/queue/runs.js";
import { isFinalFailure, sweepStuck } from "../src/queue/worker.js";
import { exportPartial, PARTIAL_FILE, readPartial } from "../src/run.js";
import { verifyList } from "../src/verify-list/verify.js";
import { testDb } from "./helpers-db.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

describe("H1: SSRF", () => {
  const no = (u: string) => expect(() => assertAllowed(new URL(u))).toThrow(NotAllowedError);
  it("refuses IPv4-mapped IPv6, CGNAT, unspecified and internal host names", () => {
    no("http://[::ffff:127.0.0.1]/");
    no("http://[::ffff:a9fe:a9fe]/latest/meta-data/");
    no("http://[::]/");
    no("http://100.64.0.1/");
    no("http://2130706433/");
    no("http://dokploy:3000/api/project.all");
    no("http://brandofferharness-harnessredis-cidiog:6379/");
    no("https://nocodb.internal/");
    expect(() => assertAllowed(new URL("https://8.8.8.8/"))).not.toThrow();
    expect(() => assertAllowed(new URL("https://[2606:4700::1111]/"))).not.toThrow();
    expect(isPrivateIp("64:ff9b::a00:1")).toBe(true);
    expect(isPrivateIp("2606:4700::1111")).toBe(false);
  });

  it("refuses a public name that resolves to a private address, on every redirect hop", async () => {
    await expect(assertPublicHost(new URL("https://evil.example/"), async () => ["93.184.216.34", "10.0.1.7"])).rejects.toBeInstanceOf(NotAllowedError);
    await expect(assertPublicHost(new URL("https://ok.example/"), async () => ["93.184.216.34"])).resolves.toBeUndefined();
    let calls = 0;
    const f = (async () => { calls++; return new Response(null, { status: 302, headers: { location: "https://rebind.example/x" } }); }) as typeof fetch;
    const lookup = async (h: string) => (h === "rebind.example" ? ["169.254.169.254"] : ["93.184.216.34"]);
    await expect(get("https://brand.example/", { fetchImpl: f, lookup })).rejects.toBeInstanceOf(NotAllowedError);
    expect(calls).toBe(1);
  });

  it("lets the search agent read only https pages on the default port", () => {
    expect(allowedForTopup("https://knoji.com/x", "brand.com", "long_prompt")).toBe(true);
    expect(allowedForTopup("http://knoji.com/x", "brand.com", "long_prompt")).toBe(false);
    expect(allowedForTopup("https://brand.com:8443/", "brand.com")).toBe(false);
    expect(allowedForTopup("https://dokploy/", "brand.com")).toBe(false);
  });

  it("verify_offers reads a deal page only on the store's own domain", async () => {
    const urls: string[] = [];
    const fetcher: Fetcher = async url => { urls.push(url); return new Response("<html><body>home</body></html>"); };
    const out = await verifyList([{ row: 2, domain: "brand.com", kind: "deal", code: null, target_url: "https://other.example/admin", value: 10,
      discount_type: "percent", title: "10% off", ends: null, market: "US", min_order: null, product: null } as never], { fetcher, gapMs: 0 });
    expect(out[0]).toMatchObject({ status: "error" });
    expect(urls.some(u => u.includes("other.example"))).toBe(false);
  });
});

describe("M3: response size", () => {
  it("stops reading a body past the limit and keeps the url", async () => {
    const big = new Response("x".repeat(2000));
    Object.defineProperty(big, "url", { value: "https://a.example/p" });
    const r = capBody(big, "https://a.example/p", 1000);
    expect(r.url).toBe("https://a.example/p");
    await expect(r.text()).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(() => capBody(new Response("x", { headers: { "content-length": "999999" } }), "u", 1000)).toThrow(BodyTooLargeError);
    expect(await capBody(new Response("small"), "u", 1000).text()).toBe("small");
  });
});

/** Gateway giả: extract_offers lỗi hoặc trả offer, các bước khác trả giá trị trống. */
const gateway = (extract: "fail" | "ok"): Gateway => ({
  async callJson(_ctx, step) {
    if (step.startsWith("extract_offers")) {
      if (extract === "fail") throw new Error("model reply did not match schema at extract_offers");
      return { offers: [{ kind: "deal", code: null, discount_type: "percent", value: 20, min_order: null, product: null, first_order_only: false, ends: null, quote: "20% off everything this week" }] } as never;
    }
    if (step.startsWith("about")) return { about: "short" } as never;
    if (step === "categories") return { categories: [] } as never;
    return { title: "Deal" } as never;
  },
  async runAgent() { return { steps: 0 }; },
});

const HOME = `<html lang="en-US"><head><title>Brandy | Shop</title><meta property="og:site_name" content="Brandy"></head>
<body><p>Shop now: 20% off everything this week. Free shipping on our products to the US.</p></body></html>`;
const site: Fetcher = async url => (new URL(url).pathname === "/" ? new Response(HOME, { headers: { "content-type": "text/html" } }) : new Response("nf", { status: 404 }));

describe("H2 and H3: a failed extraction", () => {
  it("saves no page hash and keeps old offers, so the next run reads the pages again", async () => {
    _resetRobots(); _resetHintSpacing();
    const store = memoryStore();
    const hashed: number[] = [];
    const keep: (boolean | undefined)[] = [];
    const save = store.savePageHashes.bind(store), offers = store.saveOffers.bind(store);
    store.savePageHashes = async (d, p) => { hashed.push(p.length); return save(d, p); };
    store.saveOffers = async (r, d, o, th, opts) => { keep.push(opts?.keepMissing); return offers(r, d, o, th, opts); };
    const search = async () => [];

    const r1 = await runBrand("https://brandy.example/", { fetcher: site, search, store, gateway: gateway("fail") });
    expect(r1.review.some(l => l.startsWith("extract_failed"))).toBe(true);
    expect(hashed).toEqual([]);
    expect(keep[0]).toBe(true);

    const r2 = await runBrand("https://brandy.example/", { fetcher: site, search, store, gateway: gateway("ok") });
    expect(r2.review).not.toContain("pages unchanged, reused last offers");
    expect(hashed.length).toBe(1);
    expect(keep[1]).toBe(false);
  });
});

describe("H4: batch results written as each brand finishes", () => {
  it("reads a partial file, skips a torn last line and exports the outputs", () => {
    const dir = mkdtempSync(join(tmpdir(), "batch-"));
    const r = { link: "https://a.example/", brand: null, published: [], held: [], review: ["error: x"], costUsd: 0, llmCalls: 0 };
    writeFileSync(join(dir, PARTIAL_FILE), `${JSON.stringify(r)}\n{"link":"https://b.exa`);
    expect(readPartial(dir).map(x => x.link)).toEqual(["https://a.example/"]);
    expect(exportPartial(dir).brands).toBe(1);
    expect(readFileSync(join(dir, "review.md"), "utf8")).toContain("a.example");
  });
});

describe("H5: jobs that BullMQ failed outside the worker", () => {
  it("treats a stalled-limit failure as final", () => {
    expect(isFinalFailure({ attemptsMade: 1, opts: { attempts: 3 } }, new Error("job stalled more than allowable limit"))).toBe(true);
    expect(isFinalFailure({ attemptsMade: 1, opts: { attempts: 3 } }, new Error("ECONNRESET"))).toBe(false);
  });

  it("marks stuck items failed and finalizes the run", async () => {
    const { db } = await testDb();
    const old = new Date(Date.now() - 60 * 60_000);
    await db.insert(t.runs).values({ id: "run-x", inputCount: 2, startedAt: old });
    await db.insert(t.runItems).values([{ runId: "run-x", link: "https://a.example/", status: "running" }, { runId: "run-x", link: "https://b.example/", status: "done" }]);
    const states: Record<string, string> = { [jobId("run-x", "https://a.example/")]: "failed" };
    const n = await sweepStuck(db, { getJobState: async (id: string) => (states[id] ?? "unknown") as never });
    expect(n).toBe(1);
    const items = await db.select().from(t.runItems);
    expect(items.find(i => i.link === "https://a.example/")?.status).toBe("failed");
    const [run] = await db.select().from(t.runs);
    expect(run?.status).toBe("done");
  });

  it("leaves a running job alone", async () => {
    const { db } = await testDb();
    await db.insert(t.runs).values({ id: "run-y", inputCount: 1, startedAt: new Date(Date.now() - 60 * 60_000) });
    await db.insert(t.runItems).values({ runId: "run-y", link: "https://a.example/", status: "running" });
    expect(await sweepStuck(db, { getJobState: async () => "active" as never })).toBe(0);
  });
});

describe("M7: WooCommerce cart cleanup", () => {
  it("clears the cart even when the store has coupons turned off", async () => {
    const calls: string[] = [];
    const f: Fetcher = async (url, opts) => {
      const p = new URL(url).pathname.replace("/wp-json/wc/store/v1", "");
      calls.push(`${opts?.method ?? "GET"} ${p}`);
      if (p === "/cart") return new Response(JSON.stringify({ items: [{ key: "k1" }], totals: { total_discount: "0" } }), { headers: { nonce: "N1", "cart-token": "T1" } });
      if (p === "/products") return Response.json([{ id: 7, type: "simple", is_purchasable: true, prices: { price: "1500", currency_minor_unit: 2 } }]);
      if (p === "/cart/apply-coupon") return Response.json({ code: "woocommerce_rest_cart_coupon_disabled", message: "Coupons are disabled." }, { status: 404 });
      return Response.json({});
    };
    const { CookieJar } = await import("tough-cookie");
    const out = await verifyWoo({ domain: "w.example", base: "https://w.example", market: "US", jar: new CookieJar(), fetcher: f },
      [{ code: "X", min_order: null, product: null, first_order_only: false }]);
    expect(out.brandStatus).toBe("coupons_disabled");
    expect(calls).toContain("POST /cart/remove-item");
  });
});
