import type { CallSink } from "../llm/gateway.js";
import type { Db } from "./store.js";
import { llmCalls } from "./schema.js";

/** Ghi mỗi lần gọi model vào bảng llm_calls. */
export const dbSink = (db: Db): CallSink => async r => {
  await db.insert(llmCalls).values({ runId: r.runId, domain: r.domain, step: r.step, model: r.model,
    inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd.toFixed(6), ms: r.ms });
};

/** Sink giữ trong bộ nhớ, cho CLI chạy thử và test. */
export const memorySink = (store: Parameters<CallSink>[0][]): CallSink => async r => { store.push(r); };
