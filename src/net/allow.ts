import { readFileSync } from "node:fs";
import { isIP } from "node:net";

const lists = JSON.parse(readFileSync(new URL("../../config/blocklists.json", import.meta.url), "utf8")) as {
  affiliate_tracking_domains: string[];
  affiliate_query_params: string[];
  disabled_coupon_sites: string[];
  partner_api_hosts?: string[];
};

export class NotAllowedError extends Error {
  constructor(public readonly url: string, reason: string) {
    super(`Request not allowed (${reason}): ${url}`);
  }
}

const hostMatches = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

function isPrivateIp(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "");
  if (isIP(h) === 4) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (isIP(h) === 6) return h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80");
  return false;
}

/** Chặn domain theo dõi affiliate (không tạo click giả), link có tham số affiliate, IP nội bộ và coupon site đang tắt. */
export function assertAllowed(u: URL): void {
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new NotAllowedError(u.href, "protocol");
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || isPrivateIp(host)) throw new NotAllowedError(u.href, "private address");
  if (lists.affiliate_tracking_domains.some(d => hostMatches(host, d))) throw new NotAllowedError(u.href, "affiliate tracking domain");
  // API mà Long được cho phép dùng như đối tác (SimplyCodes, 29/12/2026); trang web của site đó vẫn bị chặn.
  const partner = (lists.partner_api_hosts ?? []).includes(host);
  if (!partner && lists.disabled_coupon_sites.some(d => hostMatches(host, d))) throw new NotAllowedError(u.href, "disabled coupon site");
  for (const p of lists.affiliate_query_params) {
    if (u.searchParams.has(p)) throw new NotAllowedError(u.href, `affiliate parameter ${p}`);
  }
}
