import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

/**
 * Fetching an image from a URL someone typed into a spreadsheet (RX-16),
 * without letting the URL reach inside our network (SSRF):
 *
 * - only `http:` / `https:`, no credentials in the URL, default or 80/443
 *   ports only;
 * - the host is resolved **once per hop** and every address it resolves to
 *   must be public (no private, loopback, link-local, CGNAT, multicast,
 *   reserved or IPv4-mapped private IPv6); the connection then goes to that
 *   exact address (the `Host` header and TLS SNI keep the name), so a DNS
 *   answer that changes between the check and the connect (rebinding) can't
 *   reach anything the check didn't see;
 * - redirects are followed by hand, at most 3, each re-checked like the first;
 * - a 10 s budget for the whole fetch, a 10 MB cap (from `Content-Length` and
 *   while streaming);
 * - the `Content-Type` must be JPEG, PNG, WebP or AVIF **and** the leading
 *   bytes must say the same family.
 *
 * Failures are `ImageFetchError` with a code; `retryable` tells a job
 * whether trying again could help (a timeout, a 5xx) or not (a blocked
 * address, a wrong type).
 */

export const IMAGE_FETCH_LIMITS = {
  timeoutMs: 10_000,
  maxBytes: 10 * 1024 * 1024,
  maxRedirects: 3,
} as const;

export const FETCHABLE_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
] as const;
export type FetchableImageType = (typeof FETCHABLE_IMAGE_TYPES)[number];

export type ImageFetchErrorCode =
  | 'url_invalid'
  | 'blocked_address'
  | 'dns_failed'
  | 'too_many_redirects'
  | 'timeout'
  | 'http_error'
  | 'too_large'
  | 'wrong_type'
  | 'network';

const RETRYABLE: ReadonlySet<ImageFetchErrorCode> = new Set([
  'timeout',
  'network',
  'dns_failed',
]);

export class ImageFetchError extends Error {
  constructor(
    readonly code: ImageFetchErrorCode,
    readonly retryable = RETRYABLE.has(code),
  ) {
    super(code);
  }
}

// Two lists: a BlockList also matches IPv4 against IPv4-mapped IPv6 rules.
const BLOCKED_V4 = new BlockList();
const BLOCKED_V6 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED_V4.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED_V6.addSubnet(net, prefix, 'ipv6');
}

/** True for an address on the public internet. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !BLOCKED_V4.check(ip, 'ipv4');
  if (family !== 6) return false;
  const lower = ip.toLowerCase();
  // IPv4-mapped IPv6 in dotted form: judge the IPv4 inside (the hex form
  // is blocked outright below).
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isPublicAddress(mapped[1]);
  return !BLOCKED_V6.check(lower, 'ipv6');
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Resolve a host name to its addresses (tests stub it). */
  resolve?: (host: string) => Promise<string[]>;
  /** Which resolved addresses may be connected to (default: public only). */
  allowAddress?: (ip: string) => boolean;
  /** Which explicit ports a URL may name (default: 80 and 443 only). */
  allowPort?: (port: string) => boolean;
}

const defaultPort = (port: string) => port === '80' || port === '443';

export interface FetchedImage {
  buffer: Buffer;
  type: FetchableImageType;
  /** The URL the bytes came from (after redirects). */
  finalUrl: string;
}

const defaultResolve = async (host: string) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** The image family of the leading bytes. */
export function sniffFetchedImage(b: Buffer): FetchableImageType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return 'image/jpeg';
  if (
    b.length >= 8 &&
    b
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    b.length >= 12 &&
    b.toString('ascii', 0, 4) === 'RIFF' &&
    b.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (
    b.length >= 12 &&
    b.toString('ascii', 4, 8) === 'ftyp' &&
    /^avi[fs]$/.test(b.toString('ascii', 8, 12))
  ) {
    return 'image/avif';
  }
  return null;
}

/** A URL a person may give us, or null (syntax and scheme only; no lookup). */
export function parseImageUrl(
  raw: string,
  allowPort: (port: string) => boolean = defaultPort,
): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || !url.hostname) return null;
  if (url.port && !allowPort(url.port)) return null;
  return url;
}

async function pinnedAddress(
  url: URL,
  opts: Required<Pick<SafeFetchOptions, 'resolve' | 'allowAddress'>>,
) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host)) addresses = [host];
  else {
    try {
      addresses = await opts.resolve(host);
    } catch {
      throw new ImageFetchError('dns_failed');
    }
  }
  // Every answer must be allowed: a mixed answer is how rebinding hides.
  if (!addresses.length) throw new ImageFetchError('dns_failed');
  if (addresses.some((a) => !opts.allowAddress(a)))
    throw new ImageFetchError('blocked_address');
  return addresses[0];
}

interface Hop {
  status: number;
  location?: string;
  contentType: string;
  contentLength: number | null;
  body: NodeJS.ReadableStream & { destroy: (e?: Error) => void };
}

function request(url: URL, address: string, signal: AbortSignal): Promise<Hop> {
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        host: address,
        family: isIP(address),
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          Host: url.host,
          Accept: FETCHABLE_IMAGE_TYPES.join(', '),
          'User-Agent': 'Luna-Import/1',
        },
        servername: isIP(url.hostname) ? undefined : url.hostname,
        signal,
      },
      (res) => {
        const len = Number(res.headers['content-length']);
        resolve({
          status: res.statusCode ?? 0,
          location: res.headers.location,
          contentType: String(res.headers['content-type'] ?? '')
            .split(';')[0]
            .trim()
            .toLowerCase()
            .replace(/^image\/jpg$/, 'image/jpeg'),
          contentLength: Number.isFinite(len) ? len : null,
          body: res,
        });
      },
    );
    req.on('error', (e) =>
      reject(
        signal.aborted
          ? new ImageFetchError('timeout')
          : e instanceof ImageFetchError
            ? e
            : new ImageFetchError('network'),
      ),
    );
    req.end();
  });
}

function readCapped(
  body: Hop['body'],
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    body.on('data', (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
        body.destroy();
        reject(new ImageFetchError('too_large'));
        return;
      }
      chunks.push(c);
    });
    body.on('end', () => resolve(Buffer.concat(chunks)));
    body.on('error', () =>
      reject(new ImageFetchError(signal.aborted ? 'timeout' : 'network')),
    );
  });
}

/** Fetch one image under every rule above. */
export async function safeFetchImage(
  raw: string,
  options: SafeFetchOptions = {},
): Promise<FetchedImage> {
  const opts = {
    timeoutMs: options.timeoutMs ?? IMAGE_FETCH_LIMITS.timeoutMs,
    maxBytes: options.maxBytes ?? IMAGE_FETCH_LIMITS.maxBytes,
    maxRedirects: options.maxRedirects ?? IMAGE_FETCH_LIMITS.maxRedirects,
    resolve: options.resolve ?? defaultResolve,
    allowAddress: options.allowAddress ?? isPublicAddress,
    allowPort: options.allowPort ?? defaultPort,
  };
  let url = parseImageUrl(raw, opts.allowPort);
  if (!url) throw new ImageFetchError('url_invalid');
  const signal = AbortSignal.timeout(opts.timeoutMs);
  for (let hop = 0; ; hop++) {
    if (signal.aborted) throw new ImageFetchError('timeout');
    const address = await pinnedAddress(url, opts);
    const res = await request(url, address, signal);
    if (res.status >= 300 && res.status < 400 && res.location) {
      res.body.destroy();
      if (hop >= opts.maxRedirects)
        throw new ImageFetchError('too_many_redirects');
      const next = parseImageUrl(
        new URL(res.location, url).toString(),
        opts.allowPort,
      );
      if (!next) throw new ImageFetchError('url_invalid');
      url = next;
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      res.body.destroy();
      throw new ImageFetchError(
        'http_error',
        res.status >= 500 || res.status === 429,
      );
    }
    if (
      !(FETCHABLE_IMAGE_TYPES as readonly string[]).includes(res.contentType)
    ) {
      res.body.destroy();
      throw new ImageFetchError('wrong_type');
    }
    if (res.contentLength !== null && res.contentLength > opts.maxBytes) {
      res.body.destroy();
      throw new ImageFetchError('too_large');
    }
    const buffer = await readCapped(res.body, opts.maxBytes, signal);
    const type = sniffFetchedImage(buffer);
    if (!type || type !== res.contentType)
      throw new ImageFetchError('wrong_type');
    return { buffer, type, finalUrl: url.toString() };
  }
}
