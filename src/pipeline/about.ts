import { z } from "zod";
import type { Gateway, LlmCtx } from "../llm/gateway.js";
import { loadPrompt } from "../llm/prompts.js";
import { checkAbout } from "./validate.js";

const AboutOut = z.object({ about: z.string() });

/** Viết about; không đạt luật thì viết lại một lần kèm lỗi; vẫn không đạt thì trả null và ghi vào review. */
export async function writeAbout(brand: string, source: string, gw: Gateway, ctx: LlmCtx): Promise<{ about: string | null; issues: string[] }> {
  const system = loadPrompt("about", { brand });
  const first = await gw.callJson(ctx, "about", AboutOut, system, source);
  const a1 = first.about.replace(/\s+/g, " ").trim();
  const i1 = checkAbout(a1, brand);
  if (!i1.length) return { about: a1, issues: [] };
  const second = await gw.callJson(ctx, "about_retry", AboutOut, system,
    `${source}\n\nYour previous answer broke these rules: ${i1.join("; ")}. Previous answer: ${a1}\nWrite it again.`);
  const a2 = second.about.replace(/\s+/g, " ").trim();
  const i2 = checkAbout(a2, brand);
  return i2.length ? { about: null, issues: i2 } : { about: a2, issues: [] };
}

/** Nguồn cho about: trang About nếu có, không thì meta description và đầu trang chủ. */
export function aboutSource(metaDescription: string | null, homeText: string, aboutText?: string): string {
  return (aboutText ?? `${metaDescription ?? ""}\n${homeText}`).slice(0, 4000);
}
