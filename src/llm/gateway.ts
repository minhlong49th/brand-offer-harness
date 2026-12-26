import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateObject, type LanguageModel } from "ai";
import type { z } from "zod";
import { cfg } from "../config.js";
import { env } from "../env.js";

export class BudgetError extends Error {
  constructor(step: string) { super(`LLM call budget reached for this brand at step ${step}`); }
}

export interface LlmCtx { runId: string; domain: string; llmCalls: number }

export interface LlmCallRecord {
  runId: string; domain: string; step: string; model: string;
  inputTokens: number; outputTokens: number; costUsd: number; ms: number;
}

export type CallSink = (r: LlmCallRecord) => Promise<void>;

export interface Gateway {
  callJson<T>(ctx: LlmCtx, step: string, schema: z.ZodType<T>, system: string, input: string): Promise<T>;
}

// Giá theo 1M token, đọc từ biến môi trường để đổi model không phải sửa code.
const price = (inTok: number, outTok: number) =>
  (inTok * Number(process.env.LLM_PRICE_IN_PER_M ?? 0) + outTok * Number(process.env.LLM_PRICE_OUT_PER_M ?? 0)) / 1_000_000;

/**
 * Một chỗ duy nhất gọi model: ép đầu ra theo Zod, đếm token và chi phí, chặn khi vượt max_calls_per_brand.
 * model và sink được truyền vào để test chạy không cần mạng.
 */
export function makeGateway(opts: { model?: LanguageModel; modelName?: string; sink: CallSink }): Gateway {
  const resolve = (): { model: LanguageModel; name: string } => {
    if (opts.model) return { model: opts.model, name: opts.modelName ?? "injected" };
    const e = env();
    const provider = createOpenAICompatible({ name: "llm", baseURL: e.LLM_BASE_URL, apiKey: e.LLM_API_KEY, supportsStructuredOutputs: process.env.LLM_STRUCTURED_OUTPUTS === "true" });
    return { model: provider(e.LLM_MODEL_SMALL), name: e.LLM_MODEL_SMALL };
  };
  return {
    async callJson(ctx, step, schema, system, input) {
      const c = cfg();
      if (ctx.llmCalls >= c.llm.max_calls_per_brand) throw new BudgetError(step);
      const { model, name } = resolve();
      const started = Date.now();
      ctx.llmCalls++;
      const { object, usage } = await generateObject({
        model, schema, system,
        prompt: input.slice(0, c.llm.max_input_chars),
        temperature: 0,
        maxRetries: 2,
      });
      const inputTokens = usage.inputTokens ?? 0;
      const outputTokens = usage.outputTokens ?? 0;
      await opts.sink({ runId: ctx.runId, domain: ctx.domain, step, model: name, inputTokens, outputTokens,
        costUsd: price(inputTokens, outputTokens), ms: Date.now() - started });
      return schema.parse(object);   // kiểm lại bằng Zod, kể cả khi model không hỗ trợ structured output
    },
  };
}
