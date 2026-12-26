import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scoreRun } from "../src/eval/score-run.js";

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
});
