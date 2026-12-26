import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { BrandResult } from "../pipeline/run-brand.js";

interface Gold {
  domain: string; affiliate_link: string;
  expected: { brand: string; market: string; brand_type: string; categories: string[] };
  offers: { kind: string; code: string | null; cart_2026_12_26?: { applied: boolean } }[];
}

/**
 * So một lần chạy (results.json) với đáp án nháp trong eval/gold (C9, bản đầu). Đáp án còn chờ Long duyệt,
 * nên số offer là để xem hướng, chưa phải precision và recall cuối cùng.
 */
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
    };
  });
  const n = rows.length;
  const sum = (k: keyof (typeof rows)[number]) => rows.reduce((a, x) => a + Number(x[k]), 0);
  const summary = {
    brands: n, ran: sum("ran"), market_ok: sum("market"), brand_type_ok: sum("brand_type"), category_ok: sum("category"),
    about_ok: sum("about"), brands_with_3_offers: sum("enough"), published_offers: sum("published"),
    published_codes_in_gold: sum("codesInGold"), published_codes_not_in_gold: sum("codesNew"),
    cart_ok_gold_codes_found: `${sum("workingFound")}/${sum("workingTotal")}`,
  };
  const md = [`# Eval ${runDir}`, "",
    `Đúng market ${summary.market_ok}/${n}, brand_type ${summary.brand_type_ok}/${n}, ít nhất một category trùng ${summary.category_ok}/${n}, có about ${summary.about_ok}/${n}.`,
    `Brand đủ 3 offer đăng: ${summary.brands_with_3_offers}/${n}. Code thử giỏ áp được trong đáp án mà harness đăng: ${summary.cart_ok_gold_codes_found}.`,
    `Code đăng có trong đáp án: ${summary.published_codes_in_gold}; code đăng không có trong đáp án (cần xem tay): ${summary.published_codes_not_in_gold}.`, "",
    "| Brand | Market | Type | Category | About | Đăng | Code có trong đáp án | Code mới |", "|---|---|---|---|---|---|---|---|",
    ...rows.map(x => `| ${x.domain} | ${x.market ? "đúng" : "sai"} | ${x.brand_type ? "đúng" : "sai"} | ${x.category ? "đúng" : "sai"} | ${x.about ? "có" : "không"} | ${x.published} | ${x.codesInGold} | ${x.codesNew} |`), ""].join("\n");
  writeFileSync(`${runDir}/eval.md`, md);
  return { summary, rows, markdown: md };
}
