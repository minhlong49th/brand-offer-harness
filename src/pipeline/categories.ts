import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Gateway, LlmCtx } from "../llm/gateway.js";
import { loadPrompt } from "../llm/prompts.js";

const enums = JSON.parse(readFileSync(new URL("../../config/enums.json", import.meta.url), "utf8")) as {
  categories: { dtc: string[]; saas: string[] };
};

export const allowedCategories = (t: "dtc" | "saas") => enums.categories[t];

/** Chọn 1 category (Long, 31/12/2026); schema chỉ cho tên trong nhóm của brand_type, nên model không trả giá trị ngoài danh sách. */
export async function pickCategories(brandType: "dtc" | "saas", brand: string, about: string | null, productTitles: string[], gw: Gateway, ctx: LlmCtx): Promise<string[]> {
  const allowed = allowedCategories(brandType);
  const Name = z.enum(allowed as [string, ...string[]]);
  const Out = z.object({ categories: z.array(Name).min(1).max(2) });
  const system = loadPrompt("categories", { allowed: allowed.join(" | ") });
  const input = `Brand: ${brand}\nAbout: ${about ?? "(none)"}\nProducts: ${productTitles.slice(0, 20).join("; ")}`;
  const res = await gw.callJson(ctx, "categories", Out, system, input);
  // Long (31/12/2026): chỉ giữ 1 category, cái phù hợp nhất (model đặt nó đầu tiên).
  return [...new Set(res.categories)].slice(0, 1);
}
