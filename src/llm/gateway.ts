import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateObject } from "ai";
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

// Giá theo 1M token, đọc từ biến môi trường để đổi model không phải sửa code.
const price = (inTok: number, outTok: number) =>
  (inTok * Number(process.env.LLM_PRICE_IN_PER_M ?? 0) + outTok * Number(process.env.LLM_PRICE_OUT_PER_M ?? 0)) / 1_000_000;

export type CallSink = (r: LlmCallRecord) => Promise<void>;

/** Một chỗ duy nhất gọi model: ép đầu ra theo Zod, đếm token và chi phí, chặn khi vượt max_calls_per_brand. */
export async function callJson<T>(ctx: LlmCtx, step: string, schema: z.ZodType<T>, system: string, input: string, sink: CallSink): Promise<T> {
  const c = cfg();
  if (ctx.llmCalls >= c.llm.max_calls_per_brand) throw new BudgetError(step);
  const e = env();
  const provider = createOpenAICompatible({ name: "llm", baseURL: e.LLM_BASE_URL, apiKey: e.LLM_API_KEY });
  const started = Date.now();
  ctx.llmCalls++;
  const { object, usage } = await generateObject({
    model: provider(e.LLM_MODEL_SMALL),
    schema,
    system,
    prompt: input.slice(0, c.llm.max_input_chars),
    temperature: 0,
    maxRetries: 2,
  });
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  await sink({ runId: ctx.runId, domain: ctx.domain, step, model: e.LLM_MODEL_SMALL, inputTokens, outputTokens,
    costUsd: price(inputTokens, outputTokens), ms: Date.now() - started });
  return object as T;
}
