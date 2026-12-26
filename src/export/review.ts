import type { BrandResult } from "../pipeline/run-brand.js";

/** review.md: mỗi brand có vấn đề một mục, để Long duyệt (NocoDB đọc cùng dữ liệu ở C7). */
export function toReviewMd(results: BrandResult[], csvErrors: { row: number; issues: string[] }[]): string {
  const lines = [`# Review ${new Date().toISOString().slice(0, 10)}`, ""];
  for (const r of results) {
    if (!r.review.length && r.held.length === 0) continue;
    lines.push(`## ${r.brand?.brand ?? r.link}`, "");
    lines.push(`- Link: ${r.link}`);
    lines.push(`- Published: ${r.published.length}, held: ${r.held.length}`);
    for (const x of r.review) lines.push(`- ${x}`);
    for (const o of r.held) lines.push(`- Held (score ${o.score}): ${o.title} | quote: "${o.evidence.quote.slice(0, 120)}"`);
    lines.push("");
  }
  if (csvErrors.length) {
    lines.push("## CSV rows that failed validation", "");
    for (const e of csvErrors) lines.push(`- Row ${e.row}: ${e.issues.join("; ")}`);
  }
  return lines.join("\n") + "\n";
}
