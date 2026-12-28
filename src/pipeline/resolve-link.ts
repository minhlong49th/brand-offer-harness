import { getDomain } from "tldts";

export type Resolved =
  | { domain: string; landing: string }
  | { needs_domain: true; network: string; reason: string };

const IMPACT_HOSTS = /(^|\.)(sjv\.io|pxf\.io|ojrq\.net|evyy\.net|7eer\.net|ihwk\.net|mvvx\.net)$/;
const CJ_HOSTS = /(^|\.)(anrdoezrs\.net|jdoqocy\.com|tkqlhce\.com|dpbolvw\.net|kqzyfj\.com)$/;

const withScheme = (raw: string) => (/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);

export function registrable(hostname: string): string {
  // Store Shopify chưa có domain riêng: giữ cả xyz.myshopify.com, vì myshopify.com không phải store nào.
  if (/\.myshopify\.com$/i.test(hostname)) return hostname.toLowerCase().replace(/^www\./, "");
  return getDomain(hostname, { allowPrivateDomains: false }) ?? hostname.replace(/^www\./, "");
}

function fromUrl(raw: string): Resolved {
  const u = new URL(withScheme(raw.trim()));
  return { domain: registrable(u.hostname.toLowerCase()), landing: `${u.origin}/` };
}

/**
 * Lấy domain brand từ affiliate link mà không mở link (không tạo click).
 * landing luôn là trang chủ không kèm query, để mọi request sau không mang tham số affiliate.
 */
export function resolveLink(link: string): Resolved {
  const u = new URL(withScheme(link.trim()));
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const p = u.searchParams;
  if (/(^|\.)awin1\.com$/.test(host)) {
    const ued = p.get("ued");
    return ued ? fromUrl(ued) : { needs_domain: true, network: "awin", reason: "awin link without ued" };
  }
  if (/(^|\.)shareasale\.com$/.test(host)) {
    const dest = p.get("urllink");
    return dest ? fromUrl(dest) : { needs_domain: true, network: "shareasale", reason: "shareasale link without urllink" };
  }
  if (/(^|\.)snwbl\.io$/.test(host)) return { needs_domain: true, network: "socialsnowball", reason: "social snowball short link hides the destination" };
  if (IMPACT_HOSTS.test(host)) return { needs_domain: true, network: "impact", reason: "impact short link hides the destination" };
  if (CJ_HOSTS.test(host)) {
    const url = p.get("url");
    return url ? fromUrl(url) : { needs_domain: true, network: "cj", reason: "cj link without url" };
  }
  // UpPromote (sca_ref), GoAffPro (ref), Tapfiliate (?ref=), link thẳng tới site brand
  return fromUrl(u.href);
}
