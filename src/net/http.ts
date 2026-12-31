import Bottleneck from "bottleneck";
import { CookieJar } from "tough-cookie";
import { cfg } from "../config.js";
import { log } from "../log.js";
import { lookup as dnsLookup } from "node:dns/promises";
import { assertAllowed, assertPublicHost, type Lookup } from "./allow.js";

export { CookieJar };

const MAX_REDIRECTS = 5;
const limiters = new Map<string, Bottleneck>();

function limiterFor(host: string, rps: number): Bottleneck {
  let l = limiters.get(host);
  if (!l) {
    l = new Bottleneck({ minTime: Math.ceil(1000 / rps), maxConcurrent: 1 });
    limiters.set(host, l);
  }
  return l;
}

export interface GetOptions {
  jar?: CookieJar;
  accept?: string;
  method?: "GET" | "POST";
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  /** Số bước redirect tối đa được đi theo; 0 thì trả về ngay response 3xx để tự đọc Location. */
  maxRedirects?: number;
  fetchImpl?: typeof fetch; // cho test
  /** Phân giải DNS để kiểm IP thật; mặc định dùng DNS của máy, tắt khi test truyền fetchImpl mà không truyền lookup. */
  lookup?: Lookup | null;
}

const systemLookup: Lookup = async host => (await dnsLookup(host, { all: true, verbatim: true })).map(a => a.address);

export class TooManyRedirectsError extends Error {}
export class BodyTooLargeError extends Error {}

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

/**
 * Bọc body để đọc quá max byte thì báo lỗi thay vì giữ hết trong RAM. Content-Length lớn hơn giới hạn thì dừng ngay.
 * Giữ status, header và url của response gốc (probe đọc res.url sau redirect).
 */
export function capBody(res: Response, url: string, max: number): Response {
  if (!res.body || NULL_BODY.has(res.status)) return res;
  const len = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(len) && len > max) {
    void res.body.cancel().catch(() => undefined);
    throw new BodyTooLargeError(`Response larger than ${max} bytes (${len}): ${url}`);
  }
  let seen = 0;
  const limited = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      seen += chunk.byteLength;
      if (seen > max) ctl.error(new BodyTooLargeError(`Response larger than ${max} bytes: ${url}`));
      else ctl.enqueue(chunk);
    },
  }));
  const out = new Response(limited, { status: res.status, statusText: res.statusText, headers: res.headers });
  Object.defineProperty(out, "url", { value: res.url || url });
  return out;
}

async function once(u: URL, opts: GetOptions, method: string, body: string | undefined): Promise<Response> {
  const c = cfg();
  const doFetch = opts.fetchImpl ?? fetch;
  return limiterFor(u.host, c.per_domain_rps).schedule(async () => {
    const headers: Record<string, string> = { "user-agent": c.user_agent, accept: opts.accept ?? "*/*" };
    if (opts.contentType && body !== undefined) headers["content-type"] = opts.contentType;
    Object.assign(headers, opts.headers ?? {});
    if (opts.jar) {
      const cookie = await opts.jar.getCookieString(u.href);
      if (cookie) headers.cookie = cookie;
    }
    const started = Date.now();
    const res = await doFetch(u, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(c.http_timeout_ms) });
    if (opts.jar) {
      for (const sc of res.headers.getSetCookie?.() ?? []) await opts.jar.setCookie(sc, u.href).catch(() => undefined);
    }
    log.info({ url: u.href, method, status: res.status, ms: Date.now() - started }, "http");
    return capBody(res, u.href, c.max_body_bytes);
  });
}

/**
 * Mọi request ra ngoài đi qua đây. Kiểm từng URL (kể cả mỗi bước redirect) bằng assertAllowed,
 * giới hạn tốc độ theo host, dùng cookie jar riêng của brand, có timeout và ghi log URL đã gọi.
 */
export async function get(url: string, opts: GetOptions = {}): Promise<Response> {
  let u = new URL(url);
  let method = opts.method ?? "GET";
  let body = opts.body;
  const maxHops = opts.maxRedirects ?? MAX_REDIRECTS;
  const lookup = opts.lookup !== undefined ? opts.lookup : opts.fetchImpl ? null : systemLookup;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertAllowed(u);
    if (lookup) await assertPublicHost(u, lookup);
    const res = await once(u, opts, method, body);
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc && hop >= maxHops) return res;
    if (res.status >= 300 && res.status < 400 && loc) {
      const next = new URL(loc, u);
      // Đổi host mà giữ nguyên đường dẫn (vd. a.com -> www.a.com) là chuyển sang tên chuẩn của cùng site,
      // nên giữ POST và body. Không giữ thì /cart/add.js thành GET, giỏ trống và mọi code bị báo là không áp được.
      const sameRequestElsewhere = next.pathname === u.pathname && next.search === u.search && next.host !== u.host;
      if (res.status !== 307 && res.status !== 308 && !sameRequestElsewhere) { method = "GET"; body = undefined; }
      await res.body?.cancel().catch(() => undefined);
      u = next;
      continue;
    }
    return res;
  }
  throw new TooManyRedirectsError(`More than ${MAX_REDIRECTS} redirects: ${url}`);
}
