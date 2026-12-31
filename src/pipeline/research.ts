import { cfg } from "../config.js";
import type { BrowserDriver } from "../browser/driver.js";
import type { search } from "../net/search.js";
import { memorySink } from "../db/sink.js";
import { memoryStore, type Store } from "../db/store.js";
import { makeGateway, type CallSink, type Gateway, type LlmCallRecord, type LlmCtx } from "../llm/gateway.js";
import { get as httpGet } from "../net/http.js";
import type { Candidate } from "../schema.js";
import { aboutSource, writeAbout } from "./about.js";
import { brandStep, type BrandDraft } from "./brand-step.js";
import { pickCategories } from "./categories.js";
import { extractOffers, type Dropped } from "./extract-offers.js";
import { priceDeals, wooPriceDeals } from "./price-deals.js";

const MARKET_CURRENCY: Record<string, string> = { US: "USD", UK: "GBP", CA: "CAD", AU: "AUD", DE: "EUR", EU: "EUR" };
import type { Fetcher } from "./probe.js";

export interface ResearchResult {
  draft?: Omit<BrandDraft, "pages"> & { about: string | null; categories: string[]; existing: boolean };
  candidates: Candidate[];
  dropped: Dropped[];
  review: string[];
  llm: LlmCallRecord[];
  ctx?: LlmCtx;
  reusedOffers: boolean;
}

export interface ResearchDeps { fetcher?: Fetcher; gateway?: Gateway; sink?: CallSink; runId?: string; store?: Store; driver?: BrowserDriver; search?: typeof search;
  /** Hàng đợi truyền vào để giới hạn số brand thử giỏ cùng lúc (queue.verify_concurrency). */
  verifySlot?: <T>(fn: () => Promise<T>) => Promise<T> }

/**
 * C2 + C3 cho một link. Brand đã có trong DB thì giữ about và categories cũ, không gọi model lại.
 * Trang không đổi hash và skip_if_unchanged bật thì dùng lại ứng viên lần trước. Code độc quyền của Long luôn được thêm.
 */
export async function research(link: string, deps: ResearchDeps = {}): Promise<ResearchResult> {
  const llm: LlmCallRecord[] = [];
  const store = deps.store ?? memoryStore();
  const gw = deps.gateway ?? makeGateway({ sink: deps.sink ?? memorySink(llm) });
  const step = await brandStep(link, deps.fetcher ?? httpGet);
  if (!step.ok) return { candidates: [], dropped: [], review: [step.review], llm, reusedOffers: false };
  const { pages, ...d } = step.draft;
  const ctx: LlmCtx = { runId: deps.runId ?? `cli-${Date.now()}`, domain: d.domain, llmCalls: 0 };
  const review = [...d.notes];
  const brand = d.brand ?? d.domain;
  const existing = await store.getBrand(d.domain);
  if (existing?.reviewed) {
    // Long đã duyệt brand này trong NocoDB: dùng giá trị Long sửa thay cho giá trị harness đoán.
    if (existing.market) d.market = existing.market as typeof d.market;
    if (existing.brandType) d.brand_type = existing.brandType as typeof d.brand_type;
    d.brand = existing.brand;
    if (existing.logo) d.logo = existing.logo;
  }

  let about: string | null = existing?.about ?? null;
  let categories: string[] = (existing?.categories ?? []).slice(0, 1);
  if (!existing) {
    const ab = await writeAbout(brand, aboutSource(null, pages[0]!.text), gw, ctx).catch(e => ({ about: null, issues: [String(e)] }));
    about = ab.about;
    if (!about) review.push(`about_failed: ${ab.issues.join("; ")}`);
    if (d.brand_type) categories = await pickCategories(d.brand_type, brand, about, [], gw, ctx).catch(() => []);
  }
  if (!categories.length) review.push("categories_missing");

  const changed = await store.changedPages(d.domain, pages);
  let candidates: Candidate[] = [];
  let dropped: Dropped[] = [];
  let reusedOffers = false;
  if (!changed.length && cfg().skip_if_unchanged) {
    candidates = await store.lastCandidates(d.domain);
    reusedOffers = true;
  } else {
    try {
      const ex = await extractOffers(pages, d.currency, gw, ctx, undefined, cfg().llm.extract_passes);
      candidates = ex.candidates; dropped = ex.dropped;
    } catch (e) { review.push(`extract_failed: ${String(e)}`); }
    const pd = cfg().price_deals;
    const pdOpts = { maxCollections: pd.max_collections, collectionDeals: pd.collection_deals, productDeals: pd.product_deals,
      minPercent: pd.min_percent, minAmount: pd.min_amount };
    if (pd.enabled && d.platform === "shopify") {
      const got = await priceDeals(d.domain, deps.fetcher ?? httpGet, { ...pdOpts, navCollections: step.draft.nav_collections ?? [],
        // products.json trả giá theo tiền mà store hiển thị cho người gọi (theo IP, ví dụ VND khi chạy từ Việt Nam), không phải
        // tiền gốc của store. Lần chạy 7 ra "$4146000 Off" vì vậy. Nên chỉ ra deal số tiền khi tiền đang hiển thị trùng tiền market.
        sameCurrency: Boolean(d.presentment_currency && d.market && MARKET_CURRENCY[d.market] === d.presentment_currency.toUpperCase()) })
        .catch(e => ({ candidates: [], review: [`price_deals_failed: ${String(e).slice(0, 120)}`] }));
      candidates.push(...got.candidates); review.push(...got.review);
    } else if (pd.enabled && d.platform === "woocommerce") {
      const got = await wooPriceDeals(d.domain, deps.fetcher ?? httpGet, { ...pdOpts, marketCurrency: d.market ? MARKET_CURRENCY[d.market] ?? null : null })
        .catch(e => ({ candidates: [], review: [`price_deals_failed: ${String(e).slice(0, 120)}`] }));
      candidates.push(...got.candidates); review.push(...got.review);
    }
  }
  candidates.push(...await store.exclusiveCodes(d.domain));
  return { draft: { ...d, about, categories, existing: Boolean(existing) }, candidates, dropped, review, llm, ctx, reusedOffers };
}
