import { existsSync, readdirSync, readFileSync } from "node:fs";
import { brandStep } from "../pipeline/brand-step.js";
import { fixtureFetcher } from "./fixture-fetcher.js";

export interface ProbeRow { domain: string; platform: string; currency: string | null; market: string | null; expectedMarket: string;
  brandType: string | null; expectedBrandType: string; brand: string | null; ok: boolean; notes: string[] }

/** Tiêu chí "Xong khi" của C2: chạy bước 1–5 trên các bộ fixture có sẵn và so với eval/gold. */
export async function probeFixtures(root = "eval/fixtures"): Promise<ProbeRow[]> {
  if (!existsSync(root)) return [];
  const rows: ProbeRow[] = [];
  for (const domain of readdirSync(root)) {
    const goldPath = `eval/gold/${domain}.json`;
    if (!existsSync(goldPath)) continue;
    const gold = JSON.parse(readFileSync(goldPath, "utf8"));
    const r = await brandStep(gold.affiliate_link, fixtureFetcher(root));
    if (!r.ok) { rows.push({ domain, platform: "-", currency: null, market: null, expectedMarket: gold.expected.market,
      brandType: null, expectedBrandType: gold.expected.brand_type, brand: null, ok: false, notes: [r.review] }); continue; }
    const d = r.draft;
    rows.push({ domain, platform: d.platform, currency: d.currency, market: d.market, expectedMarket: gold.expected.market,
      brandType: d.brand_type, expectedBrandType: gold.expected.brand_type, brand: d.brand,
      ok: d.domain === domain && d.market === gold.expected.market && d.brand_type === gold.expected.brand_type, notes: d.notes });
  }
  return rows;
}
