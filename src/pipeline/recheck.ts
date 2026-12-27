import * as cheerio from "cheerio";
import type { Candidate } from "../schema.js";
import type { Fetcher } from "./probe.js";
import { loose, quoteOnPage } from "./quote-match.js";

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
/** Chữ của trang, mỗi khối (đoạn, mục danh sách, ô) một dòng, để chữ "expired" của offer bên cạnh không dính sang. */
export function blockLines(html: string): string[] {
  const $ = cheerio.load(html);
  $("script, style, noscript, template, svg").remove();
  $("br").replaceWith("\n");
  $("p, div, li, h1, h2, h3, h4, h5, h6, tr, td, section, article, header, footer, span.badge").each((_, el) => { $(el).append("\n"); });
  return $("body").text().split(/\n+/).map(norm).filter(Boolean);
}

const EXPIRED = /(expired|no longer valid|no longer available|has ended|offer ended)/i;

/**
 * Tải lại trang nguồn của từng ứng viên ngoài site brand, kiểm quote và code nằm nguyên văn trên trang, bỏ ứng viên khi gần code
 * có chữ báo hết hạn hoặc ngày hết hạn đã qua. Mỗi URL chỉ tải một lần.
 */
export async function recheckSources(cands: Candidate[], fetcher: Fetcher, today = new Date().toISOString().slice(0, 10))
  : Promise<{ kept: Candidate[]; dropped: { c: Candidate; reason: string }[] }> {
  const pages = new Map<string, string | null>();
  const kept: Candidate[] = [];
  const dropped: { c: Candidate; reason: string }[] = [];
  for (const c of cands) {
    const url = c.evidence.url;
    if (!pages.has(url)) {
      try { const r = await fetcher(url, { accept: "text/html" }); pages.set(url, r.ok ? blockLines(await r.text()).join("\n") : null); }
      catch { pages.set(url, null); }
    }
    const text = pages.get(url);
    if (!text) { dropped.push({ c, reason: "source_unreachable" }); continue; }
    const q = norm(c.evidence.quote);
    const flat = text.replace(/\n/g, " ");
    if (!q || !(text.split("\n").some(l => l.includes(q)) || flat.includes(q) || quoteOnPage(q, flat))) { dropped.push({ c, reason: "quote_not_on_page" }); continue; }
    if (c.kind === "code") {
      if (!c.code || !loose(q).includes(loose(c.code))) { dropped.push({ c, reason: "code_not_in_quote" }); continue; }
      const lines = text.split("\n").filter(l => loose(l).includes(loose(c.code!)));
      if (EXPIRED.test(q) || lines.some(l => EXPIRED.test(l))) { dropped.push({ c, reason: "expired_near_code" }); continue; }
    }
    if (c.ends && c.ends < today) { dropped.push({ c, reason: "expired" }); continue; }
    kept.push(c);
  }
  return { kept, dropped };
}
