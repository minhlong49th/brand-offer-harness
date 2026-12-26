import type { Fetcher } from "../pipeline/probe.js";

const cache = new Map<string, string[] | null>();

/** Đọc robots.txt một lần cho mỗi host, lấy Disallow của nhóm User-agent: * và nhóm có tên harness. */
export function parseRobots(txt: string, agent = "brand-offer-harness"): string[] {
  const out: string[] = [];
  let applies = false, inUa = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const k = m[1]!.toLowerCase(), v = m[2]!.trim();
    if (k === "user-agent") { if (!inUa) applies = false; inUa = true; if (v === "*" || agent.toLowerCase().includes(v.toLowerCase())) applies = true; continue; }
    inUa = false;
    if (k === "disallow" && applies && v) out.push(v);
  }
  return out;
}

export function pathAllowed(path: string, disallow: string[]): boolean {
  return !disallow.some(rule => {
    const re = new RegExp("^" + rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
    return re.test(path);
  });
}

/** true khi robots.txt cho phép đọc URL này. Không đọc được robots.txt thì coi như không cấm (theo chuẩn RFC 9309 khi lỗi 4xx). */
export async function robotsAllows(url: string, fetcher: Fetcher): Promise<boolean> {
  const u = new URL(url);
  if (!cache.has(u.host)) {
    try {
      const res = await fetcher(`${u.protocol}//${u.host}/robots.txt`, { accept: "text/plain" });
      cache.set(u.host, res.status >= 500 ? ["/"] : res.ok ? parseRobots(await res.text()) : []);
    } catch { cache.set(u.host, ["/"]); }   // lỗi mạng: không đọc site đó lần này
  }
  return pathAllowed(u.pathname + u.search, cache.get(u.host) ?? []);
}

export const _resetRobots = () => cache.clear();
