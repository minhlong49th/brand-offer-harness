import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Fetcher } from "../pipeline/probe.js";

/** Fetcher chạy không cần mạng: trả home.html, products.json, meta.json từ eval/fixtures/<domain>/, còn lại 404. */
export function fixtureFetcher(root = "eval/fixtures"): Fetcher {
  return async (url: string) => {
    const u = new URL(url);
    const domain = u.hostname.replace(/^www\./, "");
    const dir = join(root, domain);
    const map: Record<string, [string, string]> = {
      "/": ["home.html", "text/html"],
      "/products.json": ["products.json", "application/json"],
      "/meta.json": ["meta.json", "application/json"],
      "/collections/sale": ["sale.html", "text/html"],
    };
    const hit = map[u.pathname];
    const file = hit ? join(dir, hit[0]) : null;
    if (!file || !existsSync(file)) return new Response("not found", { status: 404 });
    const res = new Response(readFileSync(file), { status: 200, headers: { "content-type": hit![1] } });
    Object.defineProperty(res, "url", { value: `https://${domain}${u.pathname}` });
    return res;
  };
}
