import { cfg } from "../config.js";
import type { BrowserDriver } from "../browser/driver.js";
import type { search } from "../net/search.js";
import { memorySink } from "../db/sink.js";
import { memoryStore, type Store } from "../db/store.js";
import { makeGateway, type CallSink, type Gateway, type LlmCallRecord, type LlmCtx } from "../llm/gateway.js";
import { get as httpGet } from "../net/http.js";
import type { Candidate } from "../schema.js";
import { aboutSource, writeAbout } from "./about.js";
import { blockedBrandInfo, guessBlockedBrand, guessHomeBrand } from "./blocked-brand.js";
import { foreignCcTld, guessMarket } from "./decide.js";
import { brandStep, type BrandDraft } from "./brand-step.js";
import { allowedCategories, pickCategories } from "./categories.js";
import { extractOffers, type Dropped } from "./extract-offers.js";
import { priceDeals, wooPriceDeals } from "./price-deals.js";

const MARKET_CURRENCY: Record<string, string> = { US: "USD", UK: "GBP", CA: "CAD", AU: "AUD", DE: "EUR", EU: "EUR" };
import type { Fetcher } from "./probe.js";
import type { Page } from "./collect-pages.js";

export interface ResearchResult {
  /** about_new, logo_new: brand đã có trong DB nhưng thiếu about hoặc logo, lần này mới có, nên vẫn xuất ra CSV. */
  draft?: Omit<BrandDraft, "pages"> & { about: string | null; categories: string[]; existing: boolean; about_new?: boolean; logo_new?: boolean };
  candidates: Candidate[];
  dropped: Dropped[];
  review: string[];
  llm: LlmCallRecord[];
  ctx?: LlmCtx;
  reusedOffers: boolean;
  /** Trang chủ trả 400 trở lên: thông tin brand lấy từ kết quả tìm kiếm, không trích offer từ trang chặn. */
  homeBlocked?: boolean;
  /** Trích offer từ trang brand bị lỗi lần này (model 429, hết lượt gọi, JSON sai): offer cũ không được coi là đã hết. */
  extractFailed?: boolean;
  /** Trang cần ghi hash sau khi lưu ứng viên xong (runBrand gọi store.savePageHashes). Trống khi không trích lại. */
  pagesToHash?: Page[];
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
  const homeBlocked = d.home_status >= 400 || Boolean(d.home_unreadable);
  const site = d.host ?? d.domain;
  let blockedText = "";
  if (homeBlocked) {
    review.push(d.home_unreadable ? `home_blocked: HTTP ${d.home_status}, page has no readable text, brand info taken from search results`
      : `home_blocked: HTTP ${d.home_status}, brand info taken from search results`);
    const info = await blockedBrandInfo(d.domain, { ...(deps.search ? { search: deps.search } : {}), fetcher: deps.fetcher ?? httpGet });
    review.push(...info.review);
    blockedText = info.text;
    // Model đọc kết quả tìm kiếm (Long chọn 31/12/2026); lỗi thì quay về luật cũ (tiêu đề, regex).
    const guess = info.text ? await guessBlockedBrand(d.domain, info.text, gw, ctx).catch(e => { review.push(`blocked_guess_failed: ${String(e).slice(0, 120)}`); return null; }) : null;
    const name = guess?.name ?? info.name;
    if (name) { d.brand = name; d.evidence.brand = { url: `https://${d.domain}/`, quote: `from search results: ${name}`, source: "search" }; }
    if (!d.market) {
      if (guess?.market) {
        d.market = guess.market;
        const why = guess.marketDefaulted ? "SaaS, English results, no country shown" : guess.reason;
        review.push(`market_guessed: ${guess.market} (search results: ${why})`);
        d.evidence.market = { url: `https://${d.domain}/`, quote: `guessed from search results: ${why}` };
      } else if (info.text) {
        const g = guessMarket({ lang: null, domain: d.domain, text: info.text });
        if (g) { d.market = g.market; review.push(`market_guessed: ${g.market} (search results: ${g.reason})`); d.evidence.market = { url: `https://${d.domain}/`, quote: `guessed from search results: ${g.reason}` }; }
      }
    }
    const bt = guess?.brandType ?? info.brandType;
    if (!d.brand_type && bt) { d.brand_type = bt; review.push(`brand_type_guessed: ${bt} (search results${guess?.brandType ? `: ${guess.reason}` : ""})`); }
  }
  if (!homeBlocked && (!d.market || !d.brand_type) && pages[0]?.text.trim()) {
    // Trang chủ đọc được mà luật không quyết được: một lượt model đọc chữ trang chủ (sửa D, Long chọn 31/12/2026).
    const g = await guessHomeBrand(d.domain, d.lang ?? null, pages[0].text, gw, ctx)
      .catch(e => { review.push(`home_guess_failed: ${String(e).slice(0, 120)}`); return null; });
    if (g && !d.brand_type && g.brandType) { d.brand_type = g.brandType; review.push(`brand_type_guessed: ${g.brandType} (homepage model: ${g.reason})`); }
    if (g && !d.market && g.market && !foreignCcTld(d.domain)) {
      d.market = g.market;
      const why = g.marketDefaulted ? "SaaS, English site, no country shown" : g.reason;
      review.push(`market_guessed: ${g.market} (homepage model: ${why})`);
      d.evidence.market = { url: `https://${site}/`, quote: `guessed from homepage: ${why}` };
    }
    if (g && d.market) { const i = review.indexOf("market_unknown"); if (i >= 0) review.splice(i, 1); }
    if (g && d.brand_type) { const i = review.indexOf("brand_type_unknown"); if (i >= 0) review.splice(i, 1); }
  }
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
  // Category cũ không thuộc nhóm của brand_type hiện tại (brand đổi từ dtc sang saas hay ngược lại sau khi sửa nhận diện):
  // bỏ để chọn lại. Lần chạy lại 31/12/2026: indiegala giữ "Entertainment" của dtc khi đã là saas, 5 dòng CSV bị từ chối.
  if (d.brand_type && categories.length && !existing?.reviewed && !categories.every(c => allowedCategories(d.brand_type!).includes(c))) {
    review.push(`categories_reset: ${categories.join(", ")} is not a ${d.brand_type} category`);
    categories = [];
  }
  // Brand mới, hoặc brand đã có mà about hay category còn trống (Long, 31/12/2026: lấy đủ thông tin brand nhất có thể).
  // Brand Long đã duyệt trong NocoDB thì giữ nguyên giá trị Long để.
  const fillAbout = !existing || (!existing.about && !existing.reviewed);
  const fillCategories = !existing || (!categories.length && !existing.reviewed);
  if (fillAbout) {
    // Trang chủ bị chặn mà tìm kiếm không ra gì: không gọi model viết about từ chữ trống hay chữ của trang chặn.
    const source = homeBlocked ? blockedText : aboutSource(null, pages[0]!.text);
    if (source.trim()) {
      const ab = await writeAbout(brand, source, gw, ctx).catch(e => ({ about: null, issues: [String(e)] }));
      about = ab.about;
      if (!about) review.push(`about_failed: ${ab.issues.join("; ")}`);
    } else review.push("about_skipped: no source text");
  }
  if (fillCategories && d.brand_type) categories = await pickCategories(d.brand_type, brand, about, [], gw, ctx).catch(() => []);
  const aboutNew = Boolean(existing && !existing.about && about);
  const logoNew = Boolean(existing && !existing.logo && d.logo);
  if (!categories.length) review.push("categories_missing");

  // Trang chặn không được lưu hash, để lần sau trang thật luôn được đọc lại.
  const changed = homeBlocked ? [] : await store.changedPages(d.domain, pages);
  let candidates: Candidate[] = [];
  let dropped: Dropped[] = [];
  let reusedOffers = false;
  let extractFailed = false;
  let pagesToHash: ResearchResult["pagesToHash"];
  if (homeBlocked) {
    // Không có trang nào của brand để trích offer. Deal từ giá Shopify vẫn thử nếu meta.json cho biết đây là Shopify,
    // vì products.json có thể không bị chặn như trang chủ. Mã của Long được thêm ở cuối hàm, site gợi ý ở runBrand.
    if (cfg().price_deals.enabled && d.platform === "shopify") {
      const pd = cfg().price_deals;
      const got = await priceDeals(site, deps.fetcher ?? httpGet, { maxCollections: pd.max_collections, collectionDeals: pd.collection_deals,
        productDeals: pd.product_deals, minPercent: pd.min_percent, minAmount: pd.min_amount, navCollections: [],
        sameCurrency: Boolean(d.presentment_currency && d.market && MARKET_CURRENCY[d.market] === d.presentment_currency.toUpperCase()) })
        .catch(e => ({ candidates: [], review: [`price_deals_failed: ${String(e).slice(0, 120)}`] }));
      candidates.push(...got.candidates); review.push(...got.review);
    }
  } else if (!changed.length && cfg().skip_if_unchanged) {
    candidates = await store.lastCandidates(d.domain);
    reusedOffers = true;
  } else {
    try {
      const ex = await extractOffers(pages, d.currency, gw, ctx, undefined, cfg().llm.extract_passes);
      candidates = ex.candidates; dropped = ex.dropped;
      pagesToHash = pages;
    } catch (e) { review.push(`extract_failed: ${String(e)}`); extractFailed = true; }
    const pd = cfg().price_deals;
    const pdOpts = { maxCollections: pd.max_collections, collectionDeals: pd.collection_deals, productDeals: pd.product_deals,
      minPercent: pd.min_percent, minAmount: pd.min_amount };
    if (pd.enabled && d.platform === "shopify") {
      const got = await priceDeals(site, deps.fetcher ?? httpGet, { ...pdOpts, navCollections: step.draft.nav_collections ?? [],
        // products.json trả giá theo tiền mà store hiển thị cho người gọi (theo IP, ví dụ VND khi chạy từ Việt Nam), không phải
        // tiền gốc của store. Lần chạy 7 ra "$4146000 Off" vì vậy. Nên chỉ ra deal số tiền khi tiền đang hiển thị trùng tiền market.
        sameCurrency: Boolean(d.presentment_currency && d.market && MARKET_CURRENCY[d.market] === d.presentment_currency.toUpperCase()) })
        .catch(e => ({ candidates: [], review: [`price_deals_failed: ${String(e).slice(0, 120)}`] }));
      candidates.push(...got.candidates); review.push(...got.review);
    } else if (pd.enabled && d.platform === "woocommerce") {
      const got = await wooPriceDeals(site, deps.fetcher ?? httpGet, { ...pdOpts, marketCurrency: d.market ? MARKET_CURRENCY[d.market] ?? null : null })
        .catch(e => ({ candidates: [], review: [`price_deals_failed: ${String(e).slice(0, 120)}`] }));
      candidates.push(...got.candidates); review.push(...got.review);
    }
  }
  candidates.push(...await store.exclusiveCodes(d.domain));
  return { draft: { ...d, about, categories, existing: Boolean(existing), ...(aboutNew ? { about_new: true } : {}), ...(logoNew ? { logo_new: true } : {}) },
    candidates, dropped, review, llm, ctx, reusedOffers,
    ...(homeBlocked ? { homeBlocked: true } : {}), ...(extractFailed ? { extractFailed: true } : {}), ...(pagesToHash ? { pagesToHash } : {}) };
}
