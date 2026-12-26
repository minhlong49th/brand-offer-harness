import { z } from "zod";
import type { Gateway, LlmCtx } from "../llm/gateway.js";
import { loadPrompt } from "../llm/prompts.js";
import type { Candidate } from "../schema.js";
import { fit60 } from "./title.js";

const CUR: Record<string, string> = { US: "$", UK: "£", CA: "C$", AU: "A$", DE: "€", EU: "€" };
const Out = z.object({ title: z.string().min(3).max(80) });

/** Title cho offer loại other (quà, BOGO, bundle): model viết, code không được nằm trong title. */
export async function modelTitle(c: Candidate, market: string | null, gw: Gateway, ctx: LlmCtx): Promise<string | null> {
  const system = loadPrompt("title", { currency: CUR[market ?? "US"] ?? "$" });
  const r = await gw.callJson(ctx, "title", Out, system, `Quote: ${c.evidence.quote}\nProduct: ${c.product ?? "sitewide"}\nMinimum order: ${c.min_order ?? "none"}`);
  const t = fit60(r.title.replace(/\s+/g, " ").trim());
  if (c.code && t.toUpperCase().includes(c.code.toUpperCase())) return null;
  return t.length >= 3 ? t : null;
}
