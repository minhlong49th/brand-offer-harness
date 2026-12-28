import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readLinks } from "../src/run.js";
import { parseCsv } from "../src/verify-list/csv.js";
import { readOffers } from "../src/verify-list/read.js";
import { COLUMNS, validateRow, type Row } from "../src/pipeline/validate-offer.js";
import { resolveLink } from "../src/pipeline/resolve-link.js";

describe("examples/", () => {
  it("links.txt: every link resolves to a domain", () => {
    for (const l of readLinks("examples/links.txt")) expect("domain" in resolveLink(l)).toBe(true);
  });
  it("offers-importer.csv: 18 columns and every row passes the importer rules", () => {
    const rows = parseCsv(readFileSync("examples/offers-importer.csv", "utf8"));
    expect(rows[0]).toEqual(COLUMNS);
    for (const r of rows.slice(1)) {
      const row = Object.fromEntries(COLUMNS.map((c, i) => [c, r[i] ?? ""])) as unknown as Row;
      expect(validateRow(row)).toEqual([]);
      if (row.about) expect(row.about.length).toBeGreaterThanOrEqual(300);
    }
  });
  it("offers-simple.csv: verify reads domain, kind, code and value", () => {
    const r = readOffers(readFileSync("examples/offers-simple.csv", "utf8"));
    expect(r.problems).toEqual([]);
    expect(r.offers.map(o => [o.domain, o.kind, o.code, o.value])).toEqual([
      ["example-socks.com", "code", "SAVE10", 10], ["example-socks.com", "deal", null, 40],
      ["example-tea.co.uk", "code", "TEA5", 5], ["example-tea.co.uk", "deal", null, null],
    ]);
    expect(r.offers[0]!.ends).toBe("2027-01-31");
  });
});
