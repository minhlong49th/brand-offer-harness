import { describe, expect, it } from "vitest";
import { z } from "zod";
import { makeGateway, parseJsonReply } from "../src/llm/gateway.js";
import { scriptedModel } from "./llm-helpers.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

describe("JSON replies from endpoints without structured outputs", () => {
  it("reads fenced JSON, prose around it, and a properties wrapper", () => {
    expect(parseJsonReply('```json\n{"about":"x"}\n```')).toEqual({ about: "x" });
    expect(parseJsonReply('Here it is: {"a":1} hope that helps')).toEqual({ a: 1 });
    expect(parseJsonReply('{"type":"object","properties":{"about":"x"}}')).toEqual({ about: "x" });
    expect(() => parseJsonReply("no json here")).toThrow();
  });

  it("asks once more with the error when the first reply misses the schema, and counts one call", async () => {
    delete process.env.LLM_STRUCTURED_OUTPUTS;
    const m = scriptedModel([{ wrong: true }, { about: "fixed" }]);
    const costs: number[] = [];
    const gw = makeGateway({ model: m.model, sink: async r => { costs.push(r.inputTokens); } });
    const ctx = { runId: "r", domain: "a.com", llmCalls: 0 };
    const out = await gw.callJson(ctx, "about", z.object({ about: z.string() }), "Write about.", "page text");
    expect(out).toEqual({ about: "fixed" });
    expect(m.calls()).toBe(2);
    expect(ctx.llmCalls).toBe(1);
    expect(costs).toEqual([200]);
    expect(m.prompts[0]).toContain("JSON Schema");
    expect(m.prompts[1]).toContain("did not match the schema");
  });
});
