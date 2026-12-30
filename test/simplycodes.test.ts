import { describe, expect, it } from "vitest";
import { assertAllowed } from "../src/net/allow.js";
import { fetchSimplycodes, parseSimplycodes, simplycodesHeaders, simplycodesUrl } from "../src/pipeline/hints/simplycodes.js";

const now = new Date("2026-12-29T12:00:00Z");

describe("SimplyCodes API", () => {
  it("builds the URL and headers", () => {
    expect(simplycodesUrl("sephora.com", 0, 50)).toBe("https://api.simplycodes.com/v2/promotion/mdp/codes?slug=sephora.com&filter=top&cursor=0&perPage=50");
    expect(simplycodesHeaders({})).toEqual({ "X-Source": "extension" });
    expect(simplycodesHeaders({ SIMPLYCODES_API_KEY: "k" }).Authorization).toBe("Bearer k");
  });
  it("lets the API host through but keeps the website blocked", () => {
    expect(() => assertAllowed(new URL("https://api.simplycodes.com/v2/promotion/mdp/codes?slug=a.com"))).not.toThrow();
    expect(() => assertAllowed(new URL("https://simplycodes.com/store/a.com"))).toThrow();
  });
  it("maps promotions to hint_only candidates and drops red, stale and single-use codes", () => {
    const dropped: string[] = [];
    const body = { promotions: [
      { code: "ENJOY20", title: "20% Off Sitewide", isCode: true, health: "green", successRate: 100, lastWorkedOn: "2026-12-27T00:00:00Z",
        totalVerifications: 12, promotionDetails: { percentOff: 20, minorderText: "$50 minimum" }, redirectUrl: "https://simplycodes.com/go/x" },
      { code: "NEWBIE", title: "15% off first order", isCode: true, health: "yellow", successRate: -2 },
      { code: "DEAD10", title: "10% off", isCode: true, health: "red" },
      { code: "OLD5", title: "$5 off", isCode: true, health: "green", lastWorkedOn: "2026-01-01T00:00:00Z" },
      { code: "UNIQ-ABC123", title: "single use", isCode: true },
      { title: "Free shipping on orders over $35", isCode: false, promotionDetails: { isFreeshipping: true } },
    ], meta: { total: 6, nextUrl: "" } };
    const c = parseSimplycodes(body, "https://api.simplycodes.com/x", { now }, dropped);
    expect(c.map(x => [x.kind, x.code, x.discount_type, x.value, x.min_order])).toEqual([
      ["code", "ENJOY20", "percent", 20, 50], ["code", "NEWBIE", "percent", 15, null], ["deal", null, "free_shipping", null, 35]]);
    expect(c.every(x => x.status === "hint_only" && x.source === "simplycodes" && x.target_url === null)).toBe(true);
    expect(c[1]!.first_order_only).toBe(true);
    expect(dropped.length).toBe(2);
  });
  it("follows nextUrl and stops at maxPages", async () => {
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ promotions: [], meta: { nextUrl: "more" } }), { status: 200 });
    };
    const r = await fetchSimplycodes("a.com", fetcher as never, { perPage: 50, maxPages: 2, sleep: async () => {} });
    expect(r.bodies.length).toBe(2);
    expect(asked[1]).toContain("cursor=50");
  });
});

describe("SimplyCodes ranking and code cap", () => {
  const now = new Date("2026-12-30T00:00:00Z");
  const promo = (code: string, o: Record<string, unknown> = {}) => ({ code, title: `${code} 10% off`, isCode: true, health: "green",
    successRate: 50, lastWorkedOn: "2026-12-20", totalVerifications: 10, promotionDetails: { percentOff: 10 }, ...o });

  it("ranks green, high-success, recently working codes first and dedupes across pages", async () => {
    const { parseSimplycodesPages, scQuality } = await import("../src/pipeline/hints/simplycodes.js");
    expect(scQuality({ health: "green", successRate: 100, lastWorkedOn: "2026-12-29", totalVerifications: 50 }, now))
      .toBeGreaterThan(scQuality({ health: "yellow", successRate: -2, lastWorkedOn: "2026-10-15" }, now));
    expect(scQuality({ successRate: 0.9 }, now)).toBeCloseTo(scQuality({ successRate: 90 }, now));
    const pages = [
      { url: "u1", body: { promotions: [promo("OLDISH", { health: "yellow", successRate: -2, lastWorkedOn: "2026-10-10" }), promo("GOOD", { successRate: 95, lastWorkedOn: "2026-12-29" })] } },
      { url: "u2", body: { promotions: [promo("GOOD"), promo("MID", { successRate: 60 })] } },
    ];
    const out = parseSimplycodesPages(pages, { now });
    expect(out.map(c => c.code)).toEqual(["GOOD", "MID", "OLDISH"]);
  });

  it("tries up to 10 codes when at least half come from SimplyCodes, 5 otherwise", async () => {
    const { codeCap } = await import("../src/pipeline/verify/index.js");
    const sc = (n: number) => Array.from({ length: n }, () => ({ source: "simplycodes" as const }));
    const site = (n: number) => Array.from({ length: n }, () => ({ source: "brand_site" as const }));
    expect(codeCap([...sc(8), ...site(2)])).toBe(10);
    expect(codeCap([...sc(3), ...site(3)])).toBe(10);
    expect(codeCap([...sc(2), ...site(4)])).toBe(5);
    expect(codeCap(site(7))).toBe(5);
  });
});
