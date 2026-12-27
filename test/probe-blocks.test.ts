import { describe, expect, it } from "vitest";
import { classify } from "../src/eval/probe-blocks.js";

describe("probe-blocks classify", () => {
  const h = (o: Record<string, string> = {}) => new Headers(o);
  it("reads plain statuses", () => {
    expect(classify(200, h(), "<html>shop</html>")).toBe("ok");
    expect(classify(403, h(), "Forbidden")).toBe("blocked");
    expect(classify(429, h(), "")).toBe("rate_limited");
    expect(classify(404, h(), "")).toBe("not_found");
  });
  it("spots bot checks before the status", () => {
    expect(classify(403, h({ "cf-mitigated": "challenge" }), "")).toBe("bot_check");
    expect(classify(200, h(), "<title>Just a moment...</title>")).toBe("bot_check");
  });
});
