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

/** IPv4 dạng 4 số thành số nguyên 32 bit. */
function v4(h: string): number { return h.split(".").reduce((a, x) => a * 256 + Number(x), 0); }
const inV4 = (n: number, base: string, bits: number) => bits === 0 || Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4(base) / 2 ** (32 - bits));

/** IPv4 không ra internet: riêng, loopback, link-local (metadata 169.254.169.254), CGNAT, benchmark, multicast, dành riêng. */
const V4_BLOCKED: [string, number][] = [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]];

/** Mở rộng IPv6 thành 8 nhóm 16 bit; IPv4 nhúng ở cuối (::ffff:1.2.3.4) cũng được đọc. */
function v6Groups(h: string): number[] | null {
  let s = h.toLowerCase().split("%")[0]!;
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) { const n = v4(m[2]!); s = `${m[1]}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`; }
  const [head, tail] = s.split("::") as [string, string | undefined];
  const a = head ? head.split(":") : [], b = tail !== undefined && tail ? tail.split(":") : [];
  const fill = tail !== undefined ? 8 - a.length - b.length : 0;
  const all = [...a, ...Array(Math.max(0, fill)).fill("0"), ...b].map(x => parseInt(x || "0", 16));
  return all.length === 8 && all.every(n => Number.isFinite(n)) ? all : null;
}

/** true khi địa chỉ IP (v4 hoặc v6, kể cả trong ngoặc vuông) không phải địa chỉ công khai trên internet. */
export function isPrivateIp(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "");
  if (isIP(h) === 4) { const n = v4(h); return V4_BLOCKED.some(([b, bits]) => inV4(n, b, bits)); }
  if (isIP(h) === 6) {
    const g = v6Groups(h);
    if (!g) return true;
    if (g.every(x => x === 0)) return true;                                   // ::
    if (g.slice(0, 7).every(x => x === 0) && g[7] === 1) return true;         // ::1
    // IPv4 nhúng trong IPv6: ::ffff:a.b.c.d (mapped), ::a.b.c.d (cũ), 64:ff9b::a.b.c.d (NAT64): kiểm phần IPv4.
    const embedded = (g.slice(0, 5).every(x => x === 0) && (g[5] === 0xffff || g[5] === 0)) || (g[0] === 0x64 && g[1] === 0xff9b);
    if (embedded) return isPrivateIp(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`);
    const first = g[0]!;
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first & 0xff00) === 0xff00
      || (first === 0x2001 && g[1] === 0x0db8);
  }
  return false;
}

/** Tên host không phải tên công khai: một nhãn (dokploy, postgres, tên service của Docker) hoặc đuôi nội bộ. */
function isInternalName(host: string): boolean {
  if (isIP(host.replace(/^\[|\]$/g, ""))) return false;
  const h = host.replace(/\.$/, "");
  return !h.includes(".") || /\.(local|localhost|internal|lan|home|arpa|intranet|corp|docker)$/i.test(h);
}

/**
 * Chặn domain theo dõi affiliate (không tạo click giả), link có tham số affiliate, IP nội bộ, tên host nội bộ và coupon site đang tắt.
 * Chỉ xem URL; IP thật sau khi phân giải DNS được kiểm ở assertPublicHost (net/http.ts gọi trước mỗi request).
 */
export function assertAllowed(u: URL): void {
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new NotAllowedError(u.href, "protocol");
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || isPrivateIp(host) || isInternalName(host)) throw new NotAllowedError(u.href, "private address");
  if (lists.affiliate_tracking_domains.some(d => hostMatches(host, d))) throw new NotAllowedError(u.href, "affiliate tracking domain");
  // API mà Long được cho phép dùng như đối tác (SimplyCodes, 29/12/2026); trang web của site đó vẫn bị chặn.
  const partner = (lists.partner_api_hosts ?? []).includes(host);
  if (!partner && lists.disabled_coupon_sites.some(d => hostMatches(host, d))) throw new NotAllowedError(u.href, "disabled coupon site");
  for (const p of lists.affiliate_query_params) {
    if (u.searchParams.has(p)) throw new NotAllowedError(u.href, `affiliate parameter ${p}`);
  }
}

export type Lookup = (host: string) => Promise<string[]>;

/** Phân giải tên host và từ chối khi bất kỳ địa chỉ nào không công khai (tên công khai trỏ về IP nội bộ, DNS rebinding). */
export async function assertPublicHost(u: URL, lookup: Lookup): Promise<void> {
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return;                       // IP viết thẳng đã được assertAllowed kiểm
  const addrs = await lookup(host);
  if (!addrs.length) throw new NotAllowedError(u.href, "no address");
  const bad = addrs.find(a => isPrivateIp(a));
  if (bad) throw new NotAllowedError(u.href, `resolves to private address ${bad}`);
}
