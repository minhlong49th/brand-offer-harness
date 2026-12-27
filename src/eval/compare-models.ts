import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { runBatch } from "../run.js";
import { scoreRun } from "./score-run.js";

const Entry = z.object({
  label: z.string(), base_url_env: z.string(), key_env: z.string(),
  model: z.string().optional(), model_env: z.string().optional(),
  price_in: z.number().min(0), price_out: z.number().min(0), structured_outputs: z.boolean().default(false),
});

/**
 * So sánh model trên bộ 30 brand mẫu (C9): chạy cùng lô cho từng model bằng cách đổi biến môi trường, chấm với đáp án,
 * ghi một bảng độ đúng và chi phí. File danh sách chỉ ghi tên biến môi trường, key vẫn ở .env trên máy.
 */
export async function compareModels(file = "config/models.compare.json", only?: string[]) {
  const list = z.object({ models: z.array(Entry) }).parse(JSON.parse(readFileSync(file, "utf8"))).models
    .filter(m => !only?.length || only.some(o => m.label.includes(o)));
  const saved = { ...process.env };
  const rows: Record<string, unknown>[] = [];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (const m of list) {
    const model = m.model || (m.model_env ? saved[m.model_env] : undefined);
    const base = saved[m.base_url_env], key = saved[m.key_env];
    if (!model || !base || !key) { rows.push({ label: m.label, skipped: `missing ${!model ? "model" : !base ? m.base_url_env : m.key_env}` }); continue; }
    Object.assign(process.env, { LLM_BASE_URL: base, LLM_API_KEY: key, LLM_MODEL_SMALL: model, LLM_MODEL_AGENT: model,
      LLM_PRICE_IN_PER_M: String(m.price_in), LLM_PRICE_OUT_PER_M: String(m.price_out), LLM_STRUCTURED_OUTPUTS: String(m.structured_outputs) });
    const out = `eval/runs/compare-${stamp}/${m.label.replace(/[^\w.-]+/g, "_")}`;
    try {
      const s = await runBatch("gold", out);
      const e = scoreRun(out).summary;
      rows.push({ label: m.label, ...e, avg_cost_usd_per_brand: s.avg_cost_usd_per_brand, csv_errors: s.csv_errors });
    } catch (err) { rows.push({ label: m.label, skipped: String(err).slice(0, 200) }); }
    finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
  }
  const head = "| Model | Market | Type | Category | About | Đủ 3 offer | Code đăng có trong đáp án | Code mới | USD mỗi brand |";
  const md = [`# So sánh model ${stamp}`, "", head, "|---|---|---|---|---|---|---|---|---|",
    ...rows.map(r => r.skipped ? `| ${r.label} | bỏ qua: ${r.skipped} |||||||| `
      : `| ${r.label} | ${r.market_ok}/${r.brands} | ${r.brand_type_ok}/${r.brands} | ${r.category_ok}/${r.brands} | ${r.about_ok}/${r.brands} | ${r.brands_with_3_offers}/${r.brands} | ${r.published_codes_in_gold} | ${r.published_codes_not_in_gold} | ${r.avg_cost_usd_per_brand} |`), ""].join("\n");
  mkdirSync(`eval/runs/compare-${stamp}`, { recursive: true });
  writeFileSync(`eval/runs/compare-${stamp}/compare.md`, md);
  return { rows, markdown: md, file: `eval/runs/compare-${stamp}/compare.md` };
}
