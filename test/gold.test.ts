import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const enums = JSON.parse(readFileSync("config/enums.json", "utf8"));
const labels = Object.values(enums.discount_type) as string[];

describe("eval/gold", () => {
  const files = readdirSync("eval/gold").filter(f => f.endsWith(".json"));
  it("has 30 brands", () => expect(files.length).toBe(30));
  for (const f of files) {
    it(`${f} uses real enums`, () => {
      const g = JSON.parse(readFileSync(`eval/gold/${f}`, "utf8"));
      expect(Object.keys(enums.markets)).toContain(g.expected.market);
      expect(enums.brand_type).toContain(g.expected.brand_type);
      for (const c of g.expected.categories) expect(enums.categories[g.expected.brand_type]).toContain(c);
      for (const o of g.offers) {
        expect(enums.kind).toContain(o.kind);
        if (o.discount_type !== null) expect(labels).toContain(o.discount_type);
        if (o.exclusive === "yes") expect(o.kind).toBe("code");
      }
    });
  }
});
