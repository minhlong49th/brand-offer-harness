import { filterDeals } from "./deal-filter.js";
import { cfg } from "../config.js";
import { memoryStore } from "../db/store.js";
import type { BrandOut } from "../export/csv.js";
import { makeGateway } from "../llm/gateway.js";
import { memorySink } from "../db/sink.js";
import type { Offer } from "../schema.js";
import { dedupe } from "./dedupe.js";
import { research, type ResearchDeps, type ResearchResult } from "./research.js";
import { score } from "./score.js";
import { selectOffers } from "./select.js";
import { makeTitle } from "./title.js";
import { modelTitle } from "./title-model.js";
import { get as httpGet } from "../net/http.js";
import { verifyAll } from "./verify/index.js";
import { collectHints } from "./hints/index.js";
import { clipProduct } from "./product.js";
import { recheckSources } from "./recheck.js";
import { topup } from "./topup-agent.js";
import type { VerifyOutcome } from "./verify/types.js";

export interface BrandResult {
  link: string;
  brand: BrandOut | null;
  published: Offer[];
  held: Offer[];
  review: string[];
  costUsd: number;
  llmCalls: number;
}

/** Dòng review cho biết một nguồn offer lỗi ở lần này, nên vắng mặt không có nghĩa là offer đã hết. */
const PARTIAL = /^(extract_failed|hints_failed|topup_failed|price_deals_failed|verify_failed|save_offers_failed)\b/;

const strip = (o: Offer & { published?: boolean; parts?: unknown; reviewReasons?: unknown }): Offer => {
  const { published: _p, parts: _s, reviewReasons: _r, ...rest } = o;
  return rest;
};

/** Chạy một link qua C2–C4 và lưu vào store. Lỗi ở một bước ghi vào review, không dừng cả lô. */
export async function runBrand(link: string, deps: ResearchDeps = {}): Promise<BrandResult> {
  const c = cfg();
  const store = deps.store ?? memoryStore();
  const llm: Parameters<typeof memorySink>[0] = [];
  const keep = memorySink(llm);
  const sink = async (x: Parameters<typeof keep>[0]) => { await keep(x); await deps.sink?.(x); };
  const gw = deps.gateway ?? makeGateway({ sink });
  let r: ResearchResult;
  try { r = await research(link, { ...deps, store, gateway: gw }); }
  catch (e) { return { link, brand: null, published: [], held: [], review: [`error: ${String(e)}`], costUsd: 0, llmCalls: 0 }; }
  const costUsd = [...llm, ...r.llm].reduce((a, x) => a + x.costUsd, 0);
  if (!r.draft || !r.ctx) return { link, brand: null, published: [], held: [], review: r.review, costUsd, llmCalls: 0 };
  const d = r.draft;
  const review = [...r.review];
  if (r.reusedOffers) review.push("pages unchanged, reused last offers");
  if (!d.market) review.push("market missing, offers held");

  let cands = r.candidates;
  const fetcher = deps.fetcher ?? httpGet;
  // C6: chỉ tìm thêm khi brand chưa đủ min_offers offer dùng được từ site brand và code của Long.
  const usable = () => dedupe(cands).filter(x => x.c.source === "brand_site" || x.c.source === "exclusive").length;
  if (usable() < c.min_offers && c.topup.mode !== "off") {
    const h = await collectHints(d.brand ?? d.domain, d.domain, fetcher, deps.search ? { search: deps.search } : {})
      .catch(e => ({ candidates: [], review: [`hints_failed: ${String(e).slice(0, 120)}`] }));
    cands = [...cands, ...h.candidates];
    review.push(...h.review);
    if (h.candidates.length) review.push(`hint sites added ${h.candidates.length} unverified offers`);
    try {
      const t = await topup({ brand: d.brand ?? d.domain, domain: d.domain }, cands, usable(), gw, r.ctx, fetcher, deps.search ? { search: deps.search } : {});
      const checked = await recheckSources(t.candidates, fetcher);
      cands = [...cands, ...checked.kept];
      for (const x of checked.dropped) review.push(`topup dropped ${x.c.code ?? x.c.discount_type}: ${x.reason}`);
      if (checked.kept.length) review.push(`search agent added ${checked.kept.length} unverified offers`);
    } catch (e) { review.push(`topup_failed: ${String(e).slice(0, 160)}`); }
  }
  const fd = filterDeals(cands);
  cands = fd.kept.map(x => ({ ...x, product: clipProduct(x.product) }));
  for (const x of fd.dropped) review.push(`deal dropped (${x.reason}): ${x.c.evidence.quote.slice(0, 80)}`);
  let verified: VerifyOutcome | null = null;
  if (c.verify.enabled && d.market) {
    try {
      const doVerify = () => verifyAll(d.host ?? d.domain, d.platform as never, d.market!, cands, fetcher, deps.driver ? { driver: deps.driver } : {});
      const v = deps.verifySlot ? await deps.verifySlot(doVerify) : await doVerify();
      cands = v.cands; verified = v.outcome;
      if (v.outcome.blocked) review.push(`cart test stopped: ${v.outcome.blocked}; try again next run`);
      if (v.outcome.cartLeft) review.push("cart_not_cleared: one test cart left on the store");
      if (v.outcome.note) review.push(`cart test: ${v.outcome.note}`);
      if (v.outcome.agentJobs?.length) review.push(`queued for the browser agent: ${v.outcome.agentJobs.join(", ")}`);
      if (v.outcome.brandStatus) review.push("store has coupons disabled: codes dropped, deals kept");
      for (const k of v.outcome.checks) if (k.reason === "market_mismatch") { review.push(`cart currency ${k.currency} does not match market ${d.market}`); break; }
    } catch (e) { review.push(`verify_failed: ${String(e)}`); }
  }

  const offers: Offer[] = [];
  const meta = new Map<Offer, { parts: Record<string, number>; reasons: string[] }>();
  for (const { c: cand, sources } of dedupe(cands)) {
    const s = score({ c: cand, secondSource: sources.size > 1, verifyMethod: "api" });
    if (s.review) review.push(`${cand.code ?? cand.discount_type}: ${s.review}`);
    const reasons: string[] = [];
    if (s.review) reasons.push("cart_failed");
    if (cand.status === "hint_only") reasons.push("hint_only");
    if (cand.status === "unverifiable") reasons.push("unverifiable");
    let title = makeTitle(cand, d.market);
    if (!title) { title = await modelTitle(cand, d.market, gw, r.ctx).catch(() => null); if (title) reasons.push("title_by_model"); }
    if (!title) { review.push(`title_needed: ${cand.evidence.quote.slice(0, 80)}`); continue; }
    const o: Offer = { ...cand, title, exclusive: cand.source === "exclusive", score: s.score };
    offers.push(o);
    meta.set(o, { parts: s.parts, reasons });
  }
  const ready = Boolean(d.market && d.brand_type && d.categories.length);
  let { published, held } = ready ? selectOffers(offers, c.publish_threshold, c.max_offers, c.max_codes) : { published: [], held: offers };
  const brandReasons: string[] = [];
  if (!d.market) brandReasons.push("market_unknown");
  if (!d.brand_type) brandReasons.push("brand_type_unknown");
  if (r.homeBlocked) brandReasons.push("home_blocked");

  try {
    const scored = [...published.map(o => ({ o, pub: true })), ...held.map(o => ({ o, pub: false }))]
      .map(({ o, pub }) => ({ ...o, published: pub, parts: meta.get(o)?.parts ?? {}, reviewReasons: meta.get(o)?.reasons ?? [] }));
    // Quyết định của Long trong NocoDB (approve hoặc reject) được áp ở đây, nên CSV xuất ra theo quyết định đó.
    // Trang chủ bị chặn: không thấy offer trên site brand không có nghĩa là offer cũ đã hết, nên giữ offer cũ trong DB.
    // Không tắt offer cũ khi lần này thiếu dữ liệu: trang chủ bị chặn, trích offer lỗi, hoặc một nguồn khác lỗi giữa chừng.
    // Tắt vì lỗi tạm thời làm mất offer đang dùng và ghi outcome "gone" sai vào báo cáo ngưỡng.
    const partial = Boolean(r.homeBlocked || r.extractFailed) || review.some(l => PARTIAL.test(l));
    const saved = await store.saveOffers(r.ctx.runId, d.domain, scored, c.publish_threshold, { keepMissing: partial });
    published = saved.published.map(strip); held = saved.held.map(strip);
    if (saved.approved) review.push(`${saved.approved} offers kept as approved in review`);
    if (saved.rejected) review.push(`${saved.rejected} offers kept as rejected in review`);
  } catch (e) { review.push(`save_offers_failed: ${String(e)}`); }
  if (published.length < c.min_offers) { review.push(`only ${published.length} offers published, need ${c.min_offers}`); brandReasons.push("few_offers"); }

  try {
    await store.saveBrand({ domain: d.domain, brand: d.brand ?? d.domain, affiliateLink: d.affiliate_link, platform: d.platform,
      currency: d.currency, market: d.market, brandType: d.brand_type, logo: d.logo, about: d.about, categories: d.categories,
      evidence: d.evidence, notes: review, needsReview: brandReasons.length > 0, reviewReasons: brandReasons });
    const droppedAsCands = r.dropped.map(x => ({ reason: x.reason, c: {
      kind: x.offer.kind, code: x.offer.code, discount_type: x.offer.discount_type, value: x.offer.value, min_order: x.offer.min_order,
      product: x.offer.product, first_order_only: x.offer.first_order_only, ends: null, target_url: null,
      source: "brand_site" as const, status: "brand_display" as const,
      evidence: { url: `https://${d.domain}/`, quote: x.offer.quote.slice(0, 400), fetched_at: new Date().toISOString() } } }));
    await store.saveCandidates(r.ctx.runId, d.domain, cands, droppedAsCands);
    // Hash trang chỉ ghi khi đã trích offer và lưu ứng viên xong, để lần sau skip_if_unchanged dùng lại đúng ứng viên.
    if (r.pagesToHash?.length) await store.savePageHashes(d.domain, r.pagesToHash);
    if (verified) await store.saveVerifications(r.ctx.runId, d.domain, verified.checks);
    if (verified?.agentJobs?.length) await store.queueBrowserJobs(r.ctx.runId, d.domain, verified.agentJobs);
  } catch (e) { review.push(`save_failed: ${String(e)}`); }

  const brand: BrandOut | null = d.market && d.brand_type ? {
    brand: d.brand ?? d.domain, market: d.market, brand_type: d.brand_type, categories: d.categories, domain: d.domain,
    affiliate_link: d.affiliate_link, logo: d.logo, about: d.about, existing: d.existing,
    ...(d.about_new ? { aboutNew: true } : {}), ...(d.logo_new ? { logoNew: true } : {}),
    home: d.evidence.market?.url ?? `https://${d.domain}/`,
  } : null;
  return { link, brand, published, held, review, costUsd, llmCalls: r.ctx.llmCalls };
}
