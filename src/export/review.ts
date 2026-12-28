import type { BrandResult } from "../pipeline/run-brand.js";
import { resolveLink } from "../pipeline/resolve-link.js";

/** Dòng review chỉ là thông tin, không phải lỗi: bỏ khỏi cột lỗi. */
const INFO_LINE = /^(only \d+ offers? published|price data|hint sites skipped)/i;
const isError = (x: string) => !INFO_LINE.test(x);

function siteUrl(r: BrandResult): string {
  if (r.brand?.domain) return `https://${r.brand.domain}/`;
  try { const x = resolveLink(r.link); return "domain" in x ? `https://${x.domain}/` : r.link; } catch { return r.link; }
}
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** review.md: mỗi brand có vấn đề một mục, để Long duyệt (NocoDB đọc cùng dữ liệu ở C7). */
export function toReviewMd(results: BrandResult[], csvErrors: { row: number; issues: string[] }[]): string {
  const lines = [`# Review ${new Date().toISOString().slice(0, 10)}`, ""];
  // Site lỗi và site không có offer lên đầu, mỗi site một dòng có URL và lỗi, để Long xử lý trước.
  const failed = results.filter(r => !r.brand);
  const empty = results.filter(r => r.brand && r.published.length === 0);
  if (failed.length || empty.length) {
    lines.push(`## Site lỗi và site không có offer (${failed.length + empty.length}/${results.length})`, "");
    lines.push("| Site | URL | Affiliate link | Lỗi |", "|---|---|---|---|");
    for (const r of failed) {
      const errs = r.review.filter(isError);
      lines.push(`| ${cell(r.brand?.brand ?? siteUrl(r).replace(/^https:\/\/|\/$/g, ""))} | ${siteUrl(r)} | ${cell(r.link)} | lỗi: ${cell((errs.length ? errs : r.review).slice(0, 4).join("; ") || "không rõ")} |`);
    }
    for (const r of empty) {
      const errs = r.review.filter(isError);
      lines.push(`| ${cell(r.brand!.brand)} | ${siteUrl(r)} | ${cell(r.link)} | không có offer${errs.length ? `: ${cell(errs.slice(0, 4).join("; "))}` : ""}${r.held.length ? ` (${r.held.length} offer bị giữ)` : ""} |`);
    }
    lines.push("");
  }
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
