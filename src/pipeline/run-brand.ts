import { cfg } from "../config.js";
import type { BrandOut } from "../export/csv.js";
import type { Offer } from "../schema.js";
import { dedupe } from "./dedupe.js";
import { research, type ResearchResult } from "./research.js";
import { score } from "./score.js";
import { selectOffers } from "./select.js";
import { makeTitle } from "./title.js";

export interface BrandResult {
  link: string;
  brand: BrandOut | null;
  published: Offer[];
  held: Offer[];
  review: string[];
  costUsd: number;
}

/** Chạy một link qua C2–C4: research, khử trùng, chấm điểm, title, chọn offer. Lỗi ở một bước ghi vào review, không dừng cả lô. */
export async function runBrand(link: string, deps: Parameters<typeof research>[1] = {}): Promise<BrandResult> {
  const c = cfg();
  let r: ResearchResult;
  try { r = await research(link, deps); }
  catch (e) { return { link, brand: null, published: [], held: [], review: [`error: ${String(e)}`], costUsd: 0 }; }
  const costUsd = r.llm.reduce((a, x) => a + x.costUsd, 0);
  if (!r.draft) return { link, brand: null, published: [], held: [], review: r.review, costUsd };
  const d = r.draft;
  const review = [...r.review];
  if (!d.market) review.push("market missing, offers held");
  const offers: Offer[] = [];
  for (const { c: cand, sources } of dedupe(r.candidates)) {
    const s = score({ c: cand, secondSource: sources.size > 1 });
    if (s.review) review.push(`${cand.code ?? cand.discount_type}: ${s.review}`);
    const title = makeTitle(cand, d.market);
    if (!title) { review.push(`title_needed: ${cand.evidence.quote.slice(0, 80)}`); continue; }
    offers.push({ ...cand, title, exclusive: cand.source === "exclusive", score: s.score });
  }
  const { published, held } = d.market && d.brand_type && d.categories.length
    ? selectOffers(offers, c.publish_threshold, c.max_offers, c.max_codes) : { published: [], held: offers };
  if (published.length < c.min_offers) review.push(`only ${published.length} offers published, need ${c.min_offers}`);
  const brand: BrandOut | null = d.market && d.brand_type ? {
    brand: d.brand ?? d.domain, market: d.market, brand_type: d.brand_type, categories: d.categories, domain: d.domain,
    affiliate_link: d.affiliate_link, logo: d.logo, about: d.about,
  } : null;
  return { link, brand, published, held, review, costUsd };
}
