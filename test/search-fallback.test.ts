import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetSearchState, search, searchConfigured, searchOrder } from "../src/net/search.js";

const saved = { ...process.env };
beforeEach(() => {
  resetSearchState();
  delete process.env.SEARCH_PROVIDER; delete process.env.SEARCH_API_KEY; delete process.env.SERPER_API_KEY;
});
afterEach(() => { process.env = { ...saved }; resetSearchState(); });

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) } as any;
}
const braveOk = { web: { results: [{ title: "B", url: "https://example.com/b", description: "b" }] } };
const serperOk = { organic: [{ title: "S", link: "https://example.com/s", snippet: "s" }] };

describe("search fallback", () => {
  it("orders listed providers first, then others that have a key", () => {
    process.env.SEARCH_API_KEY = "b"; process.env.SERPER_API_KEY = "s";
    expect(searchOrder("brave")).toEqual(["brave", "serper"]);
    expect(searchOrder("serper,brave")).toEqual(["serper", "brave"]);
    delete process.env.SEARCH_API_KEY;
    expect(searchOrder("brave")).toEqual(["serper"]);
  });

  it("moves to serper when brave returns 402 and skips brave for the rest of the run", async () => {
    process.env.SEARCH_PROVIDER = "brave"; process.env.SEARCH_API_KEY = "b"; process.env.SERPER_API_KEY = "s";
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url.includes("brave") ? "brave" : "serper");
      return url.includes("brave") ? res(402, {}) : res(200, serperOk);
    }) as any;
    expect((await search("q", { fetcher }))[0]!.title).toBe("S");
    expect((await search("q", { fetcher }))[0]!.title).toBe("S");
    expect(calls).toEqual(["brave", "serper", "serper"]);
  });

  it("tries the next provider on 429 but keeps the first for later searches", async () => {
    process.env.SEARCH_PROVIDER = "brave"; process.env.SEARCH_API_KEY = "b"; process.env.SERPER_API_KEY = "s";
    let n = 0;
    const fetcher = (async (url: string) => {
      if (url.includes("brave")) return ++n === 1 ? res(429, {}) : res(200, braveOk);
      return res(200, serperOk);
    }) as any;
    expect((await search("q", { fetcher }))[0]!.title).toBe("S");
    expect((await search("q", { fetcher }))[0]!.title).toBe("B");
  });

  it("reports not configured once every provider with a key has failed", async () => {
    process.env.SEARCH_PROVIDER = "brave"; process.env.SEARCH_API_KEY = "b";
    const fetcher = (async () => res(402, {})) as any;
    expect(searchConfigured()).toBe(true);
    await expect(search("q", { fetcher })).rejects.toThrow(/402/);
    expect(searchConfigured()).toBe(false);
    await expect(search("q", { fetcher })).rejects.toThrow(/all search providers failed/);
  });
});
