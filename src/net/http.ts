import Bottleneck from "bottleneck";
import { CookieJar } from "tough-cookie";
import { cfg } from "../config.js";
import { log } from "../log.js";
import { assertAllowed } from "./allow.js";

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
  fetchImpl?: typeof fetch; // cho test
}

export class TooManyRedirectsError extends Error {}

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
    return res;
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
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertAllowed(u);
    const res = await once(u, opts, method, body);
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      u = new URL(loc, u);
      if (res.status !== 307 && res.status !== 308) { method = "GET"; body = undefined; }
      continue;
    }
    return res;
  }
  throw new TooManyRedirectsError(`More than ${MAX_REDIRECTS} redirects: ${url}`);
}
