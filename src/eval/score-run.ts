import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { BrandResult } from "../pipeline/run-brand.js";

interface Gold {
  domain: string; affiliate_link: string;
  expected: { brand: string; market: string; brand_type: string; categories: string[] };
  offers: GoldOffer[];
}

interface GoldOffer {
  kind: string; code: string | null; discount_type?: string; value?: number | null; min_order?: number | null; title?: string;
  cart_2026_12_26?: { applied: boolean };
}

/** Nhãn loại giảm trong đáp án (giống cột discount_type của importer) đổi sang loại của harness. */
const GOLD_TYPE: Record<string, string> = {
  "% off": "percent", "amount off": "amount", "up to % off": "up_to_percent",
  "free shipping": "free_shipping", "free trial": "free_trial", other: "other",
};
const near = (a: number | null | undefined, b: number | null | undefined, tol: number) =>
  (a ?? null) === null || (b ?? null) === null ? (a ?? null) === (b ?? null) : Math.abs(a! - b!) <= tol;

/**
 * Deal trong đáp án được coi là tìm thấy khi harness đăng một deal cùng loại giảm và cùng mức giảm (lệch tối đa 1).
 * Free shipping thì so đơn tối thiểu. "% off" và "up to % off" coi là cùng loại, vì trang hay viết lẫn hai cách.
 */
export function dealMatches(g: GoldOffer, o: { kind: string; discount_type: string; value: number | null; min_order: number | null }): boolean {
  if (o.kind !== "deal" || g.kind !== "deal") return false;
  const gt = GOLD_TYPE[g.discount_type ?? ""] ?? g.discount_type;
  const pct = new Set(["percent", "up_to_percent"]);
  const sameType = gt === o.discount_type || (pct.has(gt ?? "") && pct.has(o.discount_type));
  if (!sameType) return false;
  // Đáp án không ghi đơn tối thiểu nghĩa là chưa ghi chi tiết, không phải "không có đơn tối thiểu".
  if (o.discount_type === "free_shipping" || o.discount_type === "free_trial") return g.min_order == null || near(g.min_order, o.min_order, 1);
  if (o.discount_type === "other") return true;
  return near(g.value, o.value, 1);
}

/**
 * So một lần chạy (results.json) với đáp án nháp trong eval/gold (C9, bản đầu). Đáp án còn chờ Long duyệt,
 * nên số offer là để xem hướng, chưa phải precision và recall cuối cùng.
 */
type Out = { kind: string; discount_type: string; value: number | null; min_order: number | null };

function dealScore(g: Gold, published: Out[], held: Out[]) {
  const goldDeals = g.offers.filter(o => o.kind === "deal");
  const pubDeals = published.filter(o => o.kind === "deal");
  const found = goldDeals.filter(gd => pubDeals.some(o => dealMatches(gd, o)));
  const heldOnly = goldDeals.filter(gd => !found.includes(gd) && held.some(o => dealMatches(gd, o)));
  return {
    dealsTotal: goldDeals.length, dealsFound: found.length, dealsHeld: heldOnly.length,
    dealsNew: pubDeals.filter(o => !goldDeals.some(gd => dealMatches(gd, o))).length,
    missed: goldDeals.filter(gd => !found.includes(gd)).map(gd => `${gd.title ?? gd.discount_type}${heldOnly.includes(gd) ? " (bị giữ)" : ""}`),
  };
}

export function scoreRun(runDir: string, goldDir = "eval/gold") {
  const results = JSON.parse(readFileSync(`${runDir}/results.json`, "utf8")) as BrandResult[];
  const gold = readdirSync(goldDir).filter(f => f.endsWith(".json")).map(f => JSON.parse(readFileSync(`${goldDir}/${f}`, "utf8")) as Gold);
  const byLink = new Map(results.map(r => [r.link, r] as const));
  const rows = gold.map(g => {
    const r = byLink.get(g.affiliate_link);
    const b = r?.brand ?? null;
    const pubCodes = new Set((r?.published ?? []).filter(o => o.kind === "code" && o.code).map(o => o.code!.toUpperCase()));
    const goldCodes = new Set(g.offers.filter(o => o.kind === "code" && o.code).map(o => o.code!.toUpperCase()));
    const workingGold = new Set(g.offers.filter(o => o.code && o.cart_2026_12_26?.applied).map(o => o.code!.toUpperCase()));
    return {
      domain: g.domain, ran: Boolean(r),
      market: b?.market === g.expected.market, brand_type: b?.brand_type === g.expected.brand_type,
      category: Boolean(b?.categories.some(c => g.expected.categories.includes(c))),
      published: r?.published.length ?? 0, enough: (r?.published.length ?? 0) >= 3,
      codesInGold: [...pubCodes].filter(c => goldCodes.has(c)).length, codesNew: [...pubCodes].filter(c => !goldCodes.has(c)).length,
      workingFound: [...workingGold].filter(c => pubCodes.has(c)).length, workingTotal: workingGold.size,
      about: Boolean(b?.about), review: r?.review.length ?? 0,
      ...dealScore(g, r?.published ?? [], r?.held ?? []),
    };
  });
  const n = rows.length;
  const missedDeals = rows.flatMap(x => x.missed.map(t => `${x.domain}: ${t}`));
  const sum = (k: keyof (typeof rows)[number]) => rows.reduce((a, x) => a + Number(x[k]), 0);
  const summary = {
    brands: n, ran: sum("ran"), market_ok: sum("market"), brand_type_ok: sum("brand_type"), category_ok: sum("category"),
    about_ok: sum("about"), brands_with_3_offers: sum("enough"), published_offers: sum("published"),
    published_codes_in_gold: sum("codesInGold"), published_codes_not_in_gold: sum("codesNew"),
    cart_ok_gold_codes_found: `${sum("workingFound")}/${sum("workingTotal")}`,
    gold_deals_found: `${sum("dealsFound")}/${sum("dealsTotal")}`,
    gold_deals_held: sum("dealsHeld"),
    published_deals_not_in_gold: sum("dealsNew"),
  };
  const md = [`# Eval ${runDir}`, "",
    `Đúng market ${summary.market_ok}/${n}, brand_type ${summary.brand_type_ok}/${n}, ít nhất một category trùng ${summary.category_ok}/${n}, có about ${summary.about_ok}/${n}.`,
    `Brand đủ 3 offer đăng: ${summary.brands_with_3_offers}/${n}. Code thử giỏ áp được trong đáp án mà harness đăng: ${summary.cart_ok_gold_codes_found}.`,
    `Code đăng có trong đáp án: ${summary.published_codes_in_gold}; code đăng không có trong đáp án (cần xem tay): ${summary.published_codes_not_in_gold}.`,
    `Deal trong đáp án mà harness đăng: ${summary.gold_deals_found}; tìm thấy nhưng bị giữ: ${summary.gold_deals_held}; deal đăng không có trong đáp án (cần xem tay): ${summary.published_deals_not_in_gold}.`, "",
    "| Brand | Market | Type | Category | About | Đăng | Code có trong đáp án | Code mới | Deal trong đáp án | Deal mới |", "|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(x => `| ${x.domain} | ${x.market ? "đúng" : "sai"} | ${x.brand_type ? "đúng" : "sai"} | ${x.category ? "đúng" : "sai"} | ${x.about ? "có" : "không"} | ${x.published} | ${x.codesInGold} | ${x.codesNew} | ${x.dealsFound}/${x.dealsTotal} | ${x.dealsNew} |`), "",
    ...(missedDeals.length ? ["## Deal trong đáp án mà harness không đăng", "", ...missedDeals.map(t => `- ${t}`), ""] : [])].join("\n");
  writeFileSync(`${runDir}/eval.md`, md);
  return { summary, rows, markdown: md };
}
