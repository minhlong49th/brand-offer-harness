import { describe, expect, it } from "vitest";
import { isRateLimit, withRateLimitRetry } from "../src/llm/gateway.js";

describe("model 429 retry", () => {
  it("recognises 429 inside the AI SDK's RetryError", () => {
    expect(isRateLimit({ message: "Failed after 3 attempts", lastError: { statusCode: 429, message: "x" } })).toBe(true);
    expect(isRateLimit(new Error("Too Many Requests"))).toBe(true);
    expect(isRateLimit(new Error("schema mismatch"))).toBe(false);
  });
  it("waits and tries again, then gives up after the last wait", async () => {
    const waits: number[] = [];
    let n = 0;
    const ok = await withRateLimitRetry(async () => { if (n++ < 2) throw new Error("Too Many Requests"); return "done"; },
      [1, 2, 3], async ms => { waits.push(ms); });
    expect(ok).toBe("done");
    expect(waits).toEqual([1000, 2000]);
    await expect(withRateLimitRetry(async () => { throw new Error("Too Many Requests"); }, [0], async () => {})).rejects.toThrow(/Too Many/);
    await expect(withRateLimitRetry(async () => { throw new Error("other"); }, [5], async () => { throw new Error("no wait"); })).rejects.toThrow("other");
  });
});
