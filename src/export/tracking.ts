import { registrable } from "../pipeline/resolve-link.js";

/**
 * Tham số theo dõi của affiliate link (ví dụ sca_ref của UpPromote, ref của GoAffPro), để gắn vào target_url.
 * Chỉ lấy khi affiliate link nằm trên chính domain của brand; link qua máy chủ trung gian (Impact, Social Snowball...)
 * thì không có tham số nào dùng lại được. Bỏ utm_*.
 */
export function trackingParams(affiliateLink: string, domain: string): [string, string][] {
  try {
    const u = new URL(/^https?:\/\//i.test(affiliateLink) ? affiliateLink : `https://${affiliateLink}`);
    if (registrable(u.hostname.toLowerCase()) !== domain.toLowerCase()) return [];
    return [...u.searchParams.entries()].filter(([k]) => !/^utm_/i.test(k));
  } catch { return []; }
}

/** Gắn tham số theo dõi vào url, giữ tham số sẵn có; tham số trùng tên thì giữ giá trị của affiliate link. */
export function withTracking(url: string, params: [string, string][]): string {
  if (!params.length) return url;
  try {
    const u = new URL(url);
    for (const [k, v] of params) u.searchParams.set(k, v);
    return u.href;
  } catch { return url; }
}
