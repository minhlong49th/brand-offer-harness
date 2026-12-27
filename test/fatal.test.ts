import { describe, expect, it } from "vitest";
import { fatalCode } from "../src/fatal.js";

describe("fatalCode", () => {
  it("maps common startup errors", () => {
    expect(fatalCode({ code: "EADDRINUSE" })).toBe(21);
    expect(fatalCode({ code: "ECONNREFUSED" })).toBe(22);
    expect(fatalCode({ code: "ENOTFOUND" })).toBe(23);
    expect(fatalCode(new Error("Missing or invalid env: LLM_API_KEY"))).toBe(24);
    expect(fatalCode({ code: "ERR_MODULE_NOT_FOUND" })).toBe(26);
    expect(fatalCode(new Error("WRONGPASS invalid username-password pair"))).toBe(27);
    expect(fatalCode({ code: "ETIMEDOUT" })).toBe(28);
    expect(fatalCode({ code: "ECONNRESET" })).toBe(29);
    expect(fatalCode(new Error("Connection is closed."))).toBe(30);
    expect(fatalCode({ code: "ERR_INVALID_URL", message: "Invalid URL" })).toBe(31);
    expect(fatalCode(new Error("REDIS_URL trống"))).toBe(31);
    expect(fatalCode(new Error("boom"))).toBe(25);
  });
});
