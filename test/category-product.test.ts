import { describe, expect, it } from "vitest";
import { clipProduct } from "../src/pipeline/product.js";
import { validateRow, type Row } from "../src/pipeline/validate-offer.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

describe("product is at most 60 characters", () => {
  it("keeps short names, cuts long ones at a word boundary without trailing punctuation", () => {
    expect(clipProduct(null)).toBeNull();
    expect(clipProduct("  ")).toBeNull();
    expect(clipProduct("Organic Cotton Socks")).toBe("Organic Cotton Socks");
    const long = "Ultra Soft Organic Bamboo Cotton Crew Socks for Men and Women, Pack of 6 Pairs";
    const out = clipProduct(long)!;
    expect(out.length).toBeLessThanOrEqual(60);
    expect(long.startsWith(out)).toBe(true);
    expect(out).not.toMatch(/[\s,]$/);
    expect(clipProduct("A".repeat(80))!.length).toBe(60);
  });
});

describe("one category per brand", () => {
  const row = (over: Partial<Row> = {}): Row => ({
    brand: "Example Socks", market: "US", brand_type: "dtc", categories: "Women's Clothing", domain: "example-socks.com",
    affiliate_link: "https://example-socks.com/?sca_ref=1.a", logo: "", about: "", kind: "deal", code: "", target_url: "",
    discount_type: "% off", value: "10", min_order: "", product: "", title: "10% Off Sitewide", ends: "", exclusive: "", ...over,
  });
  it("accepts exactly one category and rejects two", () => {
    expect(validateRow(row())).not.toContain("categories count");
    expect(validateRow(row({ categories: "Women's Clothing|Men's Clothing" }))).toContain("categories count");
  });
  it("rejects a product longer than 60 characters", () => {
    expect(validateRow(row({ product: "x".repeat(61) }))).toContain("product length");
    expect(validateRow(row({ product: "x".repeat(60) }))).not.toContain("product length");
  });
});
