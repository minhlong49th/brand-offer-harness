import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dealMatches, scoreRun } from "../src/eval/score-run.js";

describe("eval against the gold set", () => {
  it("counts market, brand_type, category and code matches", () => {
    const dir = mkdtempSync(join(tmpdir(), "run-"));
    const g = JSON.parse(readFileSync("eval/gold/acematetennis.com.json", "utf8"));
    const offer = (code: string) => ({ kind: "code", code, discount_type: "amount", value: 50, title: "x" });
    writeFileSync(join(dir, "results.json"), JSON.stringify([{ link: g.affiliate_link, brand: { ...g.expected, domain: g.domain, about: "a",
      affiliate_link: g.affiliate_link, logo: null, existing: false }, published: [offer("ACEMATE001"), offer("NEWONE")], held: [], review: [], costUsd: 0, llmCalls: 3 }]));
    const r = scoreRun(dir);
    expect(r.summary).toMatchObject({ ran: 1, market_ok: 1, brand_type_ok: 1, category_ok: 1, published_codes_in_gold: 1, published_codes_not_in_gold: 1 });
    expect(readFileSync(join(dir, "eval.md"), "utf8")).toMatch(/acematetennis.com \| đúng/);
  });

  it("finds gold deals by type and amount, and lists the ones missed", () => {
    const dir = mkdtempSync(join(tmpdir(), "run-"));
    const g = JSON.parse(readFileSync("eval/gold/courtsidetennis.com.json", "utf8"));
    const deal = (discount_type: string, value: number | null, min_order: number | null) => ({ kind: "deal", code: null, discount_type, value, min_order, title: "x" });
    writeFileSync(join(dir, "results.json"), JSON.stringify([{ link: g.affiliate_link, brand: { ...g.expected, domain: g.domain, about: "a",
      affiliate_link: g.affiliate_link, logo: null, existing: false },
      published: [deal("free_shipping", null, 50), deal("percent", 50, null), deal("amount", 10, null)],
      held: [deal("up_to_percent", 25, null)], review: [], costUsd: 0, llmCalls: 3 }]));
    const r = scoreRun(dir);
    expect(r.rows.find(x => x.domain === g.domain)).toMatchObject({ dealsFound: 2, dealsTotal: 3, dealsHeld: 1, dealsNew: 1 });
    expect(r.summary.gold_deals_found).toMatch(/^2\/\d+$/);
    expect(readFileSync(join(dir, "eval.md"), "utf8")).toMatch(/Pickleball.*bị giữ/);
  });

  it("matches deal types the way the importer labels them", () => {
    const gold = { kind: "deal", code: null, discount_type: "free shipping", value: null, min_order: 35 };
    expect(dealMatches(gold, { kind: "deal", discount_type: "free_shipping", value: null, min_order: 35 })).toBe(true);
    expect(dealMatches(gold, { kind: "deal", discount_type: "free_shipping", value: null, min_order: 50 })).toBe(false);
    expect(dealMatches({ ...gold, discount_type: "amount off", value: 100, min_order: 899 }, { kind: "deal", discount_type: "amount", value: 100, min_order: 899 })).toBe(true);
    expect(dealMatches({ ...gold, discount_type: "amount off", value: 100 }, { kind: "code", discount_type: "amount", value: 100, min_order: null })).toBe(false);
  });
});
