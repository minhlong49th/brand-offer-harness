import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateObject, generateText, stepCountIs, zodSchema, type LanguageModel, type ToolSet } from "ai";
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
  /** Một lượt agent có tool (C6). Tính là một lần gọi trong max_calls_per_brand; token của mọi bước được cộng vào chi phí. */
  runAgent(ctx: LlmCtx, step: string, a: { system: string; prompt: string; tools: ToolSet; maxSteps: number }): Promise<{ steps: number }>;
}

// Giá theo 1M token, đọc từ biến môi trường để đổi model không phải sửa code.
const price = (inTok: number, outTok: number) =>
  (inTok * Number(process.env.LLM_PRICE_IN_PER_M ?? 0) + outTok * Number(process.env.LLM_PRICE_OUT_PER_M ?? 0)) / 1_000_000;

/**
 * Lấy một object JSON từ chữ model trả: bỏ khối ```json, lấy từ dấu { đầu tới } cuối, và gỡ lớp bọc "properties"
 * mà một số model thêm vào khi thấy JSON Schema.
 */
export function parseJsonReply(text: string): unknown {
  let t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("reply has no JSON object");
  t = t.slice(a, b + 1);
  const v = JSON.parse(t) as Record<string, unknown>;
  if (v && typeof v === "object" && "properties" in v && Object.keys(v).length <= 3 && typeof v.properties === "object") return v.properties;
  return v;
}

/** Lỗi 429 của dịch vụ model, kể cả khi AI SDK bọc nó trong RetryError sau các lần thử của chính nó. */
export function isRateLimit(e: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = e;
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    const o = cur as { statusCode?: unknown; message?: unknown; lastError?: unknown; cause?: unknown };
    if (o.statusCode === 429) return true;
    if (typeof o.message === "string" && /too many requests|rate.?limit|\b429\b/i.test(o.message)) return true;
    cur = o.lastError ?? o.cause;
  }
  return false;
}

/** Chạy fn; gặp 429 thì chờ theo từng mức trong waits (giây) rồi thử lại, hết mức thì ném lỗi cuối. */
export async function withRateLimitRetry<T>(fn: () => Promise<T>, waits: number[], sleep: (ms: number) => Promise<void>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (!isRateLimit(e) || i >= waits.length) throw e;
      await sleep((waits[i] ?? 0) * 1000);
    }
  }
}

/**
 * Một chỗ duy nhất gọi model: ép đầu ra theo Zod, đếm token và chi phí, chặn khi vượt max_calls_per_brand.
 * model và sink được truyền vào để test chạy không cần mạng.
 */
export function makeGateway(opts: { model?: LanguageModel; modelName?: string; sink: CallSink; sleep?: (ms: number) => Promise<void> }): Gateway {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const retry = <T>(fn: () => Promise<T>) => withRateLimitRetry(fn, cfg().llm.rate_limit_waits_s, sleep);
  // Mỗi lượt gọi có hạn giờ riêng (tạo mới cho mỗi lần thử lại), để một lượt treo không giữ chỗ của brand mãi.
  const timeout = (times = 1) => AbortSignal.timeout(cfg().llm.timeout_s * 1000 * times);
  const resolve = (kind: "small" | "agent" = "small"): { model: LanguageModel; name: string } => {
    if (opts.model) return { model: opts.model, name: opts.modelName ?? "injected" };
    const e = env();
    const provider = createOpenAICompatible({ name: "llm", baseURL: e.LLM_BASE_URL, apiKey: e.LLM_API_KEY, supportsStructuredOutputs: process.env.LLM_STRUCTURED_OUTPUTS === "true" });
    const name = kind === "agent" ? e.LLM_MODEL_AGENT ?? e.LLM_MODEL_SMALL : e.LLM_MODEL_SMALL;
    return { model: provider(name), name };
  };
  return {
    async callJson(ctx, step, schema, system, input) {
      const c = cfg();
      if (ctx.llmCalls >= c.llm.max_calls_per_brand) throw new BudgetError(step);
      const { model, name } = resolve();
      const started = Date.now();
      ctx.llmCalls++;
      const prompt = input.slice(0, c.llm.max_input_chars);
      if (process.env.LLM_STRUCTURED_OUTPUTS === "true") {
        const { object, usage } = await retry(() => generateObject({ model, schema, system, prompt, temperature: 0, seed: 7, maxRetries: 2, abortSignal: timeout() }));
        await opts.sink({ runId: ctx.runId, domain: ctx.domain, step, model: name, inputTokens: usage.inputTokens ?? 0,
          outputTokens: usage.outputTokens ?? 0, costUsd: price(usage.inputTokens ?? 0, usage.outputTokens ?? 0), ms: Date.now() - started });
        return schema.parse(object);
      }
      // Endpoint không ép được schema (như Synthetic với DeepSeek): đưa JSON Schema vào system prompt, tự đọc JSON,
      // kiểm bằng Zod, sai thì gọi lại một lần kèm lỗi. Hai lần gọi tính chung một lượt trong max_calls_per_brand.
      const js = JSON.stringify(zodSchema(schema as never).jsonSchema);
      const sys = `${system}\n\nReply with one JSON object only, no prose and no code fence. It must match this JSON Schema:\n${js}`;
      let inTok = 0, outTok = 0, lastErr = "";
      let messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: prompt }];
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const r = await retry(() => generateText({ model, system: sys, messages, temperature: 0, seed: 7, maxRetries: 2, abortSignal: timeout() }));
          inTok += r.usage.inputTokens ?? 0; outTok += r.usage.outputTokens ?? 0;
          try {
            const parsed = schema.safeParse(parseJsonReply(r.text));
            if (parsed.success) return parsed.data;
            lastErr = parsed.error.issues.slice(0, 5).map(i => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
          } catch (e) { lastErr = String(e); }
          messages = [...messages, { role: "assistant", content: r.text.slice(0, 4000) },
            { role: "user", content: `That reply did not match the schema (${lastErr}). Reply again with only the corrected JSON object.` }];
        }
        throw new Error(`model reply did not match schema at ${step}: ${lastErr}`);
      } finally {
        await opts.sink({ runId: ctx.runId, domain: ctx.domain, step, model: name, inputTokens: inTok, outputTokens: outTok,
          costUsd: price(inTok, outTok), ms: Date.now() - started });
      }
    },
    async runAgent(ctx, step, a) {
      if (ctx.llmCalls >= cfg().llm.max_calls_per_brand) throw new BudgetError(step);
      const { model, name } = resolve("agent");
      const started = Date.now();
      ctx.llmCalls++;
      const r = await retry(() => generateText({ model, system: a.system, prompt: a.prompt, tools: a.tools, stopWhen: stepCountIs(a.maxSteps), temperature: 0, seed: 7, maxRetries: 2, abortSignal: timeout(3) }));
      const inputTokens = r.totalUsage.inputTokens ?? 0;
      const outputTokens = r.totalUsage.outputTokens ?? 0;
      await opts.sink({ runId: ctx.runId, domain: ctx.domain, step, model: name, inputTokens, outputTokens,
        costUsd: price(inputTokens, outputTokens), ms: Date.now() - started });
      return { steps: r.steps.length };
    },
  };
}
