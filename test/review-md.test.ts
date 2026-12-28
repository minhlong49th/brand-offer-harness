import { describe, expect, it } from "vitest";
import { toReviewMd } from "../src/export/review.js";
import type { BrandResult } from "../src/pipeline/run-brand.js";

const ok = (o: Partial<BrandResult>): BrandResult => ({ link: "", brand: null, published: [], held: [], review: [], costUsd: 0, llmCalls: 0, ...o });
const brand = (domain: string, name: string) => ({ brand: name, market: "US", brand_type: "dtc", categories: [], domain, affiliate_link: "", logo: null, about: null });

describe("review.md", () => {
  it("lists failed and empty sites first with URL, affiliate link and error", () => {
    const md = toReviewMd([
      ok({ link: "https://quantumvac.com?sca_ref=1", review: ["home_status_402", "market_unknown", "price data: 2 deals"] }),
      ok({ link: "https://k.com?sca_ref=2", brand: brand("k.com", "K Jewelry") as any, review: ["cart test: BF15 rejected", "only 0 offers published, need 3"] }),
      ok({ link: "https://good.com?ref=3", brand: brand("good.com", "Good") as any, published: [{} as any, {} as any, {} as any] }),
    ], []);
    const head = md.split("\n## ")[1]!;
    expect(head).toMatch(/^Site lỗi và site không có offer \(2\/3\)/);
    expect(head).toContain("| quantumvac.com | https://quantumvac.com/ | https://quantumvac.com?sca_ref=1 | lỗi: home_status_402; market_unknown |");
    expect(head).toContain("| K Jewelry | https://k.com/ | https://k.com?sca_ref=2 | không có offer: cart test: BF15 rejected |");
    expect(head).not.toContain("good.com");
  });
  it("adds no table when every site has offers", () => {
    expect(toReviewMd([ok({ link: "https://good.com", brand: brand("good.com", "Good") as any, published: [{} as any] })], [])).not.toContain("Site lỗi");
  });
});
