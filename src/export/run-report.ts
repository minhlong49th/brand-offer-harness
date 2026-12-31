import type { BrandResult } from "../pipeline/run-brand.js";

/** Nhóm lỗi trong review theo bước, để biết bước nào hay hỏng nhất. */
export function stepOf(line: string): string | null {
  const rules: [RegExp, string][] = [
    [/^error:/, "brand_failed"], [/^home_blocked/, "home_blocked"], [/^about_failed/, "about"], [/^title_needed/, "title"], [/^(hints_failed|hint sites skipped)/, "hints"],
    [/^(tenereteam|hotdeals|goodshop|slickdeals|simplycodes): HTTP 4\d\d/, "hint_site_blocked"], [/^(tenereteam|hotdeals|goodshop|slickdeals): .*layout/, "hint_parser"],
    [/^topup_failed/, "topup"], [/^topup dropped/, "topup_dropped"], [/^verify_failed/, "verify"], [/^cart test stopped/, "cart_blocked"],
    [/^cart currency/, "cart_market_mismatch"], [/^cart_not_cleared/, "cart_not_cleared"], [/^save_|^save_offers_failed/, "save"],
    [/^market missing/, "market"], [/^needs_domain|^(domain|resolve)/i, "domain"],
  ];
  for (const [re, step] of rules) if (re.test(line)) return step;
  return null;
}

/** Báo cáo mỗi lần chạy theo C9: brand xong và lỗi, offer trung bình, % đủ 3 offer, % code đã thử giỏ, chi phí, lỗi theo bước. */
export function runReport(results: BrandResult[], minOffers = 3) {
  const n = results.length;
  const failed = results.filter(r => !r.brand).length;
  const codes = results.flatMap(r => [...r.published, ...r.held]).filter(o => o.kind === "code" && o.source !== "exclusive");
  const tested = codes.filter(o => o.status === "cart_ok" || o.status === "cart_failed").length;
  const cost = results.reduce((a, r) => a + r.costUsd, 0);
  const errors: Record<string, number> = {};
  for (const r of results) for (const s of new Set(r.review.map(stepOf).filter((x): x is string => Boolean(x)))) errors[s] = (errors[s] ?? 0) + 1;
  const summary = {
    brands: n, done: n - failed, failed,
    avg_published_per_brand: n ? +(results.reduce((a, r) => a + r.published.length, 0) / n).toFixed(2) : 0,
    pct_brands_with_3_offers: n ? Math.round(100 * results.filter(r => r.published.length >= minOffers).length / n) : 0,
    pct_codes_cart_tested: codes.length ? Math.round(100 * tested / codes.length) : 0,
    cart_ok: codes.filter(o => o.status === "cart_ok").length, cart_failed: codes.filter(o => o.status === "cart_failed").length,
    avg_cost_usd_per_brand: n ? +(cost / n).toFixed(5) : 0, total_cost_usd: +cost.toFixed(4),
    avg_llm_calls_per_brand: n ? +(results.reduce((a, r) => a + r.llmCalls, 0) / n).toFixed(2) : 0,
    errors_by_step: Object.fromEntries(Object.entries(errors).sort((a, b) => b[1] - a[1])),
  };
  const md = [`# Báo cáo lần chạy`, "",
    `Brand: ${summary.done}/${n} xong, ${failed} lỗi. Offer đăng trung bình ${summary.avg_published_per_brand} mỗi brand; ${summary.pct_brands_with_3_offers}% brand đủ ${minOffers} offer.`,
    `Code đã thử giỏ: ${summary.pct_codes_cart_tested}% (${summary.cart_ok} áp được, ${summary.cart_failed} bị từ chối).`,
    `Chi phí model trung bình ${summary.avg_cost_usd_per_brand} USD mỗi brand, ${summary.avg_llm_calls_per_brand} lần gọi.`, "",
    "| Bước | Số brand gặp lỗi |", "|---|---|", ...Object.entries(summary.errors_by_step).map(([k, v]) => `| ${k} | ${v} |`), ""].join("\n");
  return { summary, markdown: md };
}
