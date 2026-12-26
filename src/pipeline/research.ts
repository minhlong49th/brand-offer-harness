import { memorySink } from "../db/sink.js";
import { makeGateway, type CallSink, type Gateway, type LlmCallRecord } from "../llm/gateway.js";
import { get as httpGet } from "../net/http.js";
import { aboutSource, writeAbout } from "./about.js";
import { brandStep, type BrandDraft } from "./brand-step.js";
import { pickCategories } from "./categories.js";
import { extractOffers, type Dropped } from "./extract-offers.js";
import type { Fetcher } from "./probe.js";
import type { Candidate } from "../schema.js";

export interface ResearchResult {
  draft?: Omit<BrandDraft, "pages"> & { about: string | null; categories: string[] };
  candidates: Candidate[];
  dropped: Dropped[];
  review: string[];
  llm: LlmCallRecord[];
}

/** C2 + C3 cho một link: thông tin brand, about, categories, offer trích từ site brand. Chưa thử giỏ, chưa chấm điểm. */
export async function research(link: string, opts: { fetcher?: Fetcher; gateway?: Gateway; sink?: CallSink; runId?: string } = {}): Promise<ResearchResult> {
  const llm: LlmCallRecord[] = [];
  const gw = opts.gateway ?? makeGateway({ sink: opts.sink ?? memorySink(llm) });
  const step = await brandStep(link, opts.fetcher ?? httpGet);
  if (!step.ok) return { candidates: [], dropped: [], review: [step.review], llm };
  const { pages, ...d } = step.draft;
  const ctx = { runId: opts.runId ?? `cli-${Date.now()}`, domain: d.domain, llmCalls: 0 };
  const review = [...d.notes];
  const home = pages[0]!;
  const brand = d.brand ?? d.domain;
  const ab = await writeAbout(brand, aboutSource(null, home.text), gw, ctx);
  if (!ab.about) review.push(`about_failed: ${ab.issues.join("; ")}`);
  const categories = d.brand_type ? await pickCategories(d.brand_type, brand, ab.about, [], gw, ctx) : [];
  if (!categories.length) review.push("categories_missing");
  const ex = await extractOffers(pages, d.currency, gw, ctx);
  return { draft: { ...d, about: ab.about, categories }, candidates: ex.candidates, dropped: ex.dropped, review, llm };
}
