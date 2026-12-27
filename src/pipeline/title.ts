import type { Candidate } from "../schema.js";
import { saysSitewide } from "./deal-filter.js";

const CUR: Record<string, string> = { US: "$", UK: "£", CA: "C$", AU: "A$", DE: "€", EU: "€" };

const num = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

export function fit60(s: string): string {
  if (s.length <= 60) return s;
  return s.slice(0, 60).replace(/\s+\S*$/, "");
}

/** Title theo template; trả null cho discount_type=other (quà, BOGO, bundle), phần đó để model viết. */
export function makeTitle(o: Pick<Candidate, "discount_type" | "value" | "min_order" | "product" | "first_order_only" | "kind"> & { evidence?: { quote: string } },
  market: string | null): string | null {
  const cur = CUR[market ?? "US"] ?? "$";
  const v = o.value ?? 0;
  const head = o.discount_type === "percent" && o.value ? `${num(v)}% Off`
    : o.discount_type === "up_to_percent" && o.value ? `Up to ${num(v)}% Off`
    : o.discount_type === "amount" && o.value ? `${cur}${num(v)} Off`
    : o.discount_type === "free_shipping" ? "Free Shipping"
    : o.discount_type === "free_trial" ? "Free Trial" : null;
  if (!head) return null;
  // Code giữ "Sitewide" như trước (thử giỏ đã kiểm). Deal chỉ ghi "Sitewide" khi câu trích nói vậy.
  const sitewide = o.kind === "code" || !o.evidence || saysSitewide(o.evidence.quote);
  const scope = o.first_order_only ? "Your First Order" : o.product ?? (sitewide ? "Sitewide" : "");
  const min = o.min_order ? ` on Orders ${cur}${num(o.min_order)}+` : "";
  const code = o.kind === "code" ? " w/Code" : "";
  if (o.discount_type === "free_shipping") return fit60(`${head}${min || (sitewide ? " Sitewide" : "")}${code}`);
  if (o.discount_type === "free_trial") return fit60(`${head}${o.product ? ` of ${o.product}` : ""}${code}`);
  return fit60(`${head}${scope ? ` ${scope}` : ""}${min}${code}`);
}
