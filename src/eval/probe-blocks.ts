/**
 * Bài thử chặn: đo xem máy đang chạy (VPS hay PC) có bị store và trang coupon chặn không.
 * Chỉ đọc: mỗi store tải trang chủ, /products.json?limit=1 và GET /cart.js (không thêm hàng, không áp code).
 * Trang coupon chỉ tải robots.txt và trang chủ. Không gọi model, không bấm gì, không vượt trang kiểm tra bot.
 * Dùng: pnpm harness probe-blocks [thư mục lưu]   (mặc định eval/blocks/<thời điểm>)
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cfg } from "../config.js";

const COUPON_SITES = ["www.tenereteam.com", "www.hotdeals.com", "www.goodshop.com", "www.retailmenot.com", "www.couponbirds.com"];
const STORE_GAP_MS = 3_000;
const COUPON_GAP_MS = 10_000;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface ProbeRow { site: string; path: string; status: number | string; verdict: "ok" | "blocked" | "bot_check" | "rate_limited" | "error" | "not_found"; note: string }

export function classify(status: number, headers: Headers, body: string): ProbeRow["verdict"] {
  if (status === 429) return "rate_limited";
  if (headers.get("cf-mitigated") === "challenge" || /just a moment|cf-chl-|challenge-platform|captcha|are you a human|verify you are human|px-captcha|datadome/i.test(body.slice(0, 20_000))) return "bot_check";
  if (status === 403 || status === 401 || status === 503) return "blocked";
  if (status === 404) return "not_found";
  if (status >= 400) return "error";
  return "ok";
}

async function probe(site: string, path: string): Promise<ProbeRow> {
  try {
    const res = await fetch(`https://${site}${path}`, { headers: { "user-agent": cfg().user_agent, accept: "*/*" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
    const body = await res.text();
    const verdict = classify(res.status, res.headers, body);
    const note = res.redirected ? `chuyển tới ${new URL(res.url).host}` : "";
    return { site, path, status: res.status, verdict, note };
  } catch (e) {
    return { site, path, status: "lỗi", verdict: "error", note: String(e).slice(0, 80) };
  }
}

export async function probeBlocks(outDir?: string) {
  const dir = outDir ?? join("eval", "blocks", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const stores = readdirSync("eval/gold").filter(f => f.endsWith(".json")).map(f => JSON.parse(readFileSync(join("eval/gold", f), "utf8")).domain as string);
  const rows: ProbeRow[] = [];
  for (const d of stores) {
    for (const p of ["/", "/products.json?limit=1", "/cart.js"]) {
      const r = await probe(d, p);
      rows.push(r);
      console.log(`${r.site}${r.path} ${r.status} ${r.verdict}`);
      if (r.verdict === "bot_check" || r.verdict === "rate_limited") break;   // dừng store đó, không thử vượt
      await sleep(STORE_GAP_MS);
    }
  }
  for (const s of COUPON_SITES) {
    for (const p of ["/robots.txt", "/"]) {
      const r = await probe(s, p);
      rows.push(r);
      console.log(`${r.site}${r.path} ${r.status} ${r.verdict}`);
      await sleep(COUPON_GAP_MS);
      if (r.verdict !== "ok") break;
    }
  }
  const count = (v: ProbeRow["verdict"], set: ProbeRow[]) => set.filter(r => r.verdict === v).length;
  const storeRows = rows.filter(r => !COUPON_SITES.includes(r.site));
  const blockedStores = [...new Set(storeRows.filter(r => ["blocked", "bot_check", "rate_limited"].includes(r.verdict)).map(r => r.site))];
  const md = [
    `# Bài thử chặn ${new Date().toISOString()}`, "",
    `Store: ${stores.length}, request: ${storeRows.length}, ok ${count("ok", storeRows)}, chặn ${count("blocked", storeRows)}, kiểm tra bot ${count("bot_check", storeRows)}, 429 ${count("rate_limited", storeRows)}, lỗi ${count("error", storeRows)}, 404 ${count("not_found", storeRows)}.`,
    `Store bị chặn ít nhất một lần: ${blockedStores.join(", ") || "không"}.`, "",
    "| Site | Đường dẫn | Status | Kết luận | Ghi chú |", "|---|---|---|---|---|",
    ...rows.map(r => `| ${r.site} | ${r.path} | ${r.status} | ${r.verdict} | ${r.note} |`),
  ].join("\n");
  writeFileSync(join(dir, "blocks.md"), md);
  writeFileSync(join(dir, "blocks.csv"), ["site,path,status,verdict,note", ...rows.map(r => [r.site, r.path, r.status, r.verdict, JSON.stringify(r.note)].join(","))].join("\n"));
  return { dir, rows, blockedStores };
}
