/**
 * `fetch` replacement for outgoing calls to addresses that users or browsers supply (HS-7).
 *
 * The target name is resolved ONCE per request, every returned address is checked and the
 * connection is bound to exactly one of them. A second DNS answer (DNS rebinding) therefore has no
 * effect. Method: `lookup` option of `net.connect` / `http.request`
 * (https://nodejs.org/api/net.html#socketconnectoptions-connectlistener,
 * https://nodejs.org/api/http.html#httprequestoptions-callback). Node calls our `lookup` instead of
 * the resolver. For https the `host` stays the original name, so SNI and the certificate check use
 * the name and only the IP is pinned. No extra dependency is needed.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

export type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;

export const systemResolve: Resolve = (host) => dnsLookup(host, { all: true });

const internalV4 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  internalV4.addSubnet(net, prefix, 'ipv4');
}
// IPv6: only global unicast 2000::/3 is public. That excludes loopback, link-local, ULA and mapped
// IPv4. Transition ranges that embed IPv4 addresses are excluded as well.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const transitionV6 = new BlockList();
for (const [net, prefix] of [
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
] as const) {
  transitionV6.addSubnet(net, prefix, 'ipv6');
}
const multicastV4 = new BlockList();
multicastV4.addSubnet('224.0.0.0', 3, 'ipv4');

/** True for a routable public address. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !internalV4.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6') && !transitionV6.check(address, 'ipv6');
}

/** Never a valid target, not even when internal targets are allowed. */
function isNeverAllowed(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return multicastV4.check(address, 'ipv4');
  return family !== 6 || address === '::' || /^ff/i.test(address);
}

/**
 * Ports that `fetch` refuses ("bad ports", https://fetch.spec.whatwg.org/#port-blocking). The
 * built-in `fetch` failed at once for them; so does this replacement (no connection attempt).
 */
const BAD_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
]);

export interface PinnedFetchOptions {
  /** Allow loopback, private and link-local targets (self-hosted Git servers, ntfy; D-200). */
  allowInternal?: boolean;
  /** Replaces the address rule completely. For tests. */
  allowAddress?: (address: string) => boolean;
  /** Name resolution; tests pass a stub. */
  resolve?: Resolve;
  /** Redirects followed with `redirect: 'follow'`, each one checked again. Default 3. */
  maxRedirects?: number;
  /** Largest accepted response body (after decompression). Default 10 MiB. */
  maxBytes?: number;
  /** Whole request. Default 30 s. */
  timeoutMs?: number;
}

/** Why a request was not sent. The text never holds addresses. */
export class BlockedTargetError extends Error {}

/** Connection options that pin the IP and keep the name for SNI and the certificate check. */
export function pinnedConnection(url: URL, addresses: { address: string; family: number }[]) {
  const address = addresses[0]!;
  const lookup: LookupFunction = (_host, options, callback) => {
    if ((options as { all?: boolean }).all) {
      (callback as unknown as (e: null, a: unknown[]) => void)(null, addresses);
    } else callback(null, address.address, address.family);
  };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return {
    host,
    lookup,
    ...(url.protocol === 'https:' && !isIP(host) ? { servername: host } : {}),
  };
}

interface Prepared {
  method: string;
  headers: Record<string, string>;
  body: Buffer | null;
  signal: AbortSignal | null;
}

async function prepare(input: string | URL | Request, init: RequestInit = {}) {
  const request = input instanceof Request ? input : null;
  const headers = new Headers(request?.headers);
  new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  let body: Buffer | null = null;
  const raw = init.body ?? null;
  if (raw !== null) {
    if (typeof raw === 'string') body = Buffer.from(raw);
    else if (raw instanceof URLSearchParams) {
      body = Buffer.from(raw.toString());
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
      }
    } else if (raw instanceof Blob) body = Buffer.from(await raw.arrayBuffer());
    else if (ArrayBuffer.isView(raw))
      body = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    else if (raw instanceof ArrayBuffer) body = Buffer.from(raw);
    else throw new TypeError('Unsupported request body.');
  } else if (request?.body) body = Buffer.from(await request.arrayBuffer());
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate, br');
  const prepared: Prepared = {
    method: (init.method ?? request?.method ?? 'GET').toUpperCase(),
    headers: Object.fromEntries(headers),
    body,
    signal: init.signal ?? request?.signal ?? null,
  };
  return prepared;
}

export function createPinnedFetch(options: PinnedFetchOptions = {}): typeof fetch {
  const resolve = options.resolve ?? systemResolve;
  const maxRedirects = options.maxRedirects ?? 3;
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const allowed =
    options.allowAddress ??
    ((address: string) =>
      !isNeverAllowed(address) && (options.allowInternal || isPublicAddress(address)));

  /** Resolves once, checks ALL answers and returns the one address to connect to. */
  async function pick(url: URL): Promise<{ address: string; family: number }[]> {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const family = isIP(host);
    const answers = family ? [{ address: host, family }] : await resolve(host);
    if (answers.length === 0 || !answers.every((a) => allowed(a.address))) {
      throw new BlockedTargetError('Das Ziel ist nicht zulässig.');
    }
    // All answers were checked: the connection may fall back between them (happy eyeballs), but
    // never to an address that was not part of this one resolution.
    return answers;
  }

  function once(url: URL, prepared: Prepared, signal: AbortSignal): Promise<IncomingMessage> {
    return pick(url).then(
      (addresses) =>
        new Promise<IncomingMessage>((done, fail) => {
          const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
          const req = send(
            {
              ...pinnedConnection(url, addresses),
              port: url.port || undefined,
              path: `${url.pathname}${url.search}`,
              method: prepared.method,
              headers: {
                ...prepared.headers,
                ...(prepared.body ? { 'content-length': String(prepared.body.length) } : {}),
              },
              // No connection reuse: every request is bound to its own checked address.
              agent: false,
              signal,
            },
            done,
          );
          req.on('error', fail);
          req.end(prepared.body ?? undefined);
        }),
    );
  }

  async function readBody(res: IncomingMessage): Promise<Buffer> {
    const length = Number(res.headers['content-length']);
    if (length > maxBytes) {
      res.destroy();
      throw new BlockedTargetError('Die Antwort ist zu groß.');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const count = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes) return cb(new BlockedTargetError('Die Antwort ist zu groß.'));
        chunks.push(chunk);
        cb();
      },
    });
    const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
    const decoder =
      encoding === 'gzip'
        ? createGunzip()
        : encoding === 'deflate'
          ? createInflate()
          : encoding === 'br'
            ? createBrotliDecompress()
            : null;
    await (decoder ? pipeline(res, decoder, count) : pipeline(res, count));
    return Buffer.concat(chunks);
  }

  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const prepared = await prepare(input, init);
    const mode = init?.redirect ?? (input instanceof Request ? input.redirect : 'follow');
    const signal = AbortSignal.any([
      AbortSignal.timeout(timeoutMs),
      ...(prepared.signal ? [prepared.signal] : []),
    ]);
    let url = new URL(input instanceof Request ? input.url : String(input));
    for (let hops = 0; ; hops++) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new BlockedTargetError('Das Ziel ist nicht zulässig.');
      }
      if (BAD_PORTS.has(Number(url.port)))
        throw new BlockedTargetError('Das Ziel ist nicht zulässig.');
      const res = await once(url, prepared, signal);
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location) {
        if (mode === 'error') {
          res.destroy();
          throw new TypeError('Redirect not allowed.');
        }
        if (mode === 'follow') {
          res.resume();
          if (hops >= maxRedirects || !URL.canParse(location, url.href)) {
            throw new BlockedTargetError('Zu viele Umleitungen.');
          }
          const next = new URL(location, url);
          if (next.origin !== url.origin) delete prepared.headers.authorization;
          if (
            status === 303 ||
            ((status === 301 || status === 302) && prepared.method === 'POST')
          ) {
            prepared.method = 'GET';
            prepared.body = null;
            delete prepared.headers['content-type'];
          }
          url = next;
          continue;
        }
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.headers)) {
        if (name === 'content-encoding' || name === 'content-length') continue;
        for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
          headers.append(name, v);
        }
      }
      const bodyless = prepared.method === 'HEAD' || [101, 204, 205, 304].includes(status);
      const body = bodyless ? (res.resume(), null) : await readBody(res);
      return new Response(body, { status, statusText: res.statusMessage ?? '', headers });
    }
  }) as typeof fetch;
}
