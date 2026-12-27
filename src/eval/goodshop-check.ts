/**
 * Kiểm bộ đọc Goodshop trên một trang thật: tải đúng một trang (sau khi đọc robots.txt), lưu HTML,
 * chạy parseGoodshop và so với số code có trong HTML. Không gọi model, không bấm gì.
 * Dùng: pnpm tsx src/eval/goodshop-check.ts sephora.com [thư mục lưu]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { goodshopUrl, parseGoodshop } from "../pipeline/hints/goodshop.js";

const domain = process.argv[2] ?? "sephora.com";
const out = process.argv[3] ?? "goodshop-check";
mkdirSync(out, { recursive: true });
const ua = "Mozilla/5.0 (compatible; brand-offer-harness/0.1)";

const robots = await fetch("https://www.goodshop.com/robots.txt", { headers: { "user-agent": ua } });
const rtxt = robots.ok ? await robots.text() : "";
console.log(`robots.txt: HTTP ${robots.status}`);
if (/^\s*disallow:\s*\/coupons\b/im.test(rtxt) || /^\s*disallow:\s*\/\s*$/im.test(rtxt)) { console.log("robots.txt chặn /coupons, dừng"); process.exit(0); }
await new Promise(r => setTimeout(r, 10_000));

const url = goodshopUrl(domain);
const res = await fetch(url, { headers: { "user-agent": ua, accept: "text/html" } });
console.log(`${url}: HTTP ${res.status}`);
if (!res.ok) process.exit(0);
const html = await res.text();
writeFileSync(join(out, `${domain}.html`), html);

const ldBlocks = (html.match(/<script[^>]+application\/ld\+json/gi) ?? []).length;
const inLd = new Set([...html.matchAll(/"discountCode"\s*:\s*"([^"]+)"/g)].map(m => m[1]!.toUpperCase()));
const inClip = new Set([...html.matchAll(/data-clipboard-text="([^"]+)"/g)].map(m => m[1]!.toUpperCase()));
const got = parseGoodshop(url, html);
const gotSet = new Set(got.map(c => c.code!.toUpperCase()));
const missed = [...new Set([...inLd, ...inClip])].filter(c => !gotSet.has(c));

const lines = [
  `# Goodshop check: ${domain}`, "",
  `- HTML: ${html.length} ký tự, ${ldBlocks} khối JSON-LD`,
  `- discountCode trong HTML: ${inLd.size}`,
  `- data-clipboard-text trong HTML: ${inClip.size}`,
  `- parseGoodshop lấy được: ${got.length}`,
  `- Có trong HTML mà bộ đọc bỏ: ${missed.join(", ") || "không"}`,
  "", "| code | loại | mức | min | hết hạn | quote |", "|---|---|---|---|---|---|",
  ...got.map(c => `| ${c.code} | ${c.discount_type} | ${c.value ?? ""} | ${c.min_order ?? ""} | ${c.ends ?? ""} | ${c.evidence.quote.slice(0, 90).replace(/\|/g, "/")} |`),
];
writeFileSync(join(out, "goodshop_check.md"), lines.join("\n"));
console.log(lines.join("\n"));
