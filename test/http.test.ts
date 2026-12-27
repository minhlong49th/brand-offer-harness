import { describe, expect, it } from "vitest";
import { NotAllowedError } from "../src/net/allow.js";
import { CookieJar, get } from "../src/net/http.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

const fakeFetch = (routes: Record<string, () => Response>): typeof fetch =>
  (async (input: string | URL | Request) => {
    const href = input instanceof URL ? input.href : String(input);
    const r = routes[href];
    if (!r) throw new Error(`unexpected request ${href}`);
    return r();
  }) as typeof fetch;

describe("get", () => {
  it("rejects a tracking domain before any request is sent", async () => {
    let called = false;
    const f = (async () => { called = true; return new Response("x"); }) as typeof fetch;
    await expect(get("https://www.awin1.com/cread.php?x=1", { fetchImpl: f })).rejects.toBeInstanceOf(NotAllowedError);
    expect(called).toBe(false);
  });

  it("checks every redirect hop and refuses a hop to a tracking domain", async () => {
    const f = fakeFetch({
      "https://brand-a.test/go": () => new Response(null, { status: 302, headers: { location: "https://track.uppromote.com/c" } }),
    });
    await expect(get("https://brand-a.test/go", { fetchImpl: f })).rejects.toBeInstanceOf(NotAllowedError);
  });

  it("follows allowed redirects and keeps cookies per jar", async () => {
    const jar = new CookieJar();
    const f = fakeFetch({
      "https://brand-b.test/": () => new Response(null, { status: 301, headers: { location: "https://www.brand-b.test/", "set-cookie": "cart=1; Path=/; Domain=brand-b.test" } }),
      "https://www.brand-b.test/": () => new Response("home", { status: 200 }),
    });
    const res = await get("https://brand-b.test/", { fetchImpl: f, jar });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("home");
    expect(await jar.getCookieString("https://www.brand-b.test/")).toContain("cart=1");
  });

  it("keeps POST and body when a store moves the same path to its www host", async () => {
    const seen: string[] = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const href = input instanceof URL ? input.href : String(input);
      seen.push(`${init?.method} ${href} ${init?.body ?? ""}`);
      if (href === "https://brand-c.test/cart/add.js") return new Response(null, { status: 301, headers: { location: "https://www.brand-c.test/cart/add.js" } });
      return Response.json({ ok: true });
    }) as typeof fetch;
    await get("https://brand-c.test/cart/add.js", { fetchImpl: f, method: "POST", body: "{\"id\":1}", contentType: "application/json" });
    expect(seen[1]).toBe('POST https://www.brand-c.test/cart/add.js {"id":1}');
  });

  it("returns the redirect itself when maxRedirects is 0", async () => {
    const f = fakeFetch({ "https://brand-e.test/cart.js": () => new Response(null, { status: 301, headers: { location: "https://www.brand-e.test/cart.js" } }) });
    const res = await get("https://brand-e.test/cart.js", { fetchImpl: f, maxRedirects: 0 });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://www.brand-e.test/cart.js");
  });

  it("turns POST into GET when a 302 goes to another page", async () => {
    const seen: string[] = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const href = input instanceof URL ? input.href : String(input);
      seen.push(`${init?.method} ${href}`);
      if (href === "https://brand-d.test/localization") return new Response(null, { status: 302, headers: { location: "https://brand-d.test/" } });
      return new Response("home");
    }) as typeof fetch;
    await get("https://brand-d.test/localization", { fetchImpl: f, method: "POST", body: "x=1", contentType: "application/x-www-form-urlencoded" });
    expect(seen[1]).toBe("GET https://brand-d.test/");
  });

  it("spaces requests to one host by per_domain_rps", async () => {
    const f = fakeFetch({ "https://brand-c.test/a": () => new Response("a"), "https://brand-c.test/b": () => new Response("b") });
    const t0 = Date.now();
    await Promise.all([get("https://brand-c.test/a", { fetchImpl: f }), get("https://brand-c.test/b", { fetchImpl: f })]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(4900); // 0.2 rps -> 5 s between the two
  }, 15000);
});
