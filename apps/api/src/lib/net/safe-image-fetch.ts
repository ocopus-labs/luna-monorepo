import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import {
  FETCHABLE_IMAGE_TYPES,
  sniffFetchedImage,
  type FetchableImageType,
} from './image-sniff';
import { isPublicAddress } from './ip-policy';

export { FETCHABLE_IMAGE_TYPES, sniffFetchedImage, type FetchableImageType };
export { isPublicAddress };

/**
 * Fetching an image from a URL someone typed into a spreadsheet (RX-16),
 * without letting the URL reach inside our network (SSRF):
 *
 * - only `http:` / `https:`, no credentials in the URL, default or 80/443
 *   ports only;
 * - the host is resolved **once per hop** and every address it resolves to
 *   must be public (`ip-policy.ts`); the connection then goes to that exact
 *   address (the `Host` header and TLS SNI keep the name), so a DNS answer
 *   that changes between the check and the connect (rebinding) can't reach
 *   anything the check didn't see;
 * - redirects are followed by hand, at most 3, each re-checked like the first;
 * - a 10 s budget for the whole fetch, a 10 MB cap (from `Content-Length` and
 *   while streaming);
 * - the `Content-Type` must be JPEG, PNG, WebP or AVIF **and** the leading
 *   bytes must say the same family (`image-sniff.ts`).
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

type Policy = Required<SafeFetchOptions>;

export interface FetchedImage {
  buffer: Buffer;
  type: FetchableImageType;
  /** The URL the bytes came from (after redirects). */
  finalUrl: string;
}

const WEB_PORTS = new Set(['80', '443']);
const WEB_PROTOCOLS = new Set(['http:', 'https:']);
const defaultPort = (port: string) => WEB_PORTS.has(port);

const defaultResolve = async (host: string) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

function policyOf(options: SafeFetchOptions): Policy {
  return {
    timeoutMs: options.timeoutMs ?? IMAGE_FETCH_LIMITS.timeoutMs,
    maxBytes: options.maxBytes ?? IMAGE_FETCH_LIMITS.maxBytes,
    maxRedirects: options.maxRedirects ?? IMAGE_FETCH_LIMITS.maxRedirects,
    resolve: options.resolve ?? defaultResolve,
    allowAddress: options.allowAddress ?? isPublicAddress,
    allowPort: options.allowPort ?? defaultPort,
  };
}

function toUrl(raw: string): URL | null {
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
}

/** A URL that names a user and password is never followed. */
const hasCredentials = (url: URL) => !!(url.username || url.password);

/** A URL a person may give us, or null (syntax and scheme only; no lookup). */
export function parseImageUrl(
  raw: string,
  allowPort: (port: string) => boolean = defaultPort,
): URL | null {
  const url = toUrl(raw);
  if (!url || !WEB_PROTOCOLS.has(url.protocol)) return null;
  if (hasCredentials(url) || !url.hostname) return null;
  if (url.port && !allowPort(url.port)) return null;
  return url;
}

async function addressesOf(url: URL, policy: Policy): Promise<string[]> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return [host];
  try {
    return await policy.resolve(host);
  } catch {
    throw new ImageFetchError('dns_failed');
  }
}

/** The one address this hop connects to; every answer must be allowed. */
async function pinnedAddress(url: URL, policy: Policy): Promise<string> {
  const addresses = await addressesOf(url, policy);
  // A mixed answer (one public, one private) is how rebinding hides.
  if (!addresses.length) throw new ImageFetchError('dns_failed');
  if (!addresses.every(policy.allowAddress)) {
    throw new ImageFetchError('blocked_address');
  }
  return addresses[0];
}

interface Hop {
  status: number;
  location?: string;
  contentType: string;
  contentLength: number | null;
  body: NodeJS.ReadableStream & { destroy: (e?: Error) => void };
}

/** The media type of a `Content-Type` header, lower case (`image/jpg` → jpeg). */
function mediaTypeOf(header: unknown): string {
  const type = (typeof header === 'string' ? header : '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  return type === 'image/jpg' ? 'image/jpeg' : type;
}

function hopOf(res: http.IncomingMessage): Hop {
  const len = Number(res.headers['content-length']);
  return {
    status: res.statusCode ?? 0,
    location: res.headers.location,
    contentType: mediaTypeOf(res.headers['content-type']),
    contentLength: Number.isFinite(len) ? len : null,
    body: res,
  };
}

function requestError(e: unknown, signal: AbortSignal): ImageFetchError {
  if (signal.aborted) return new ImageFetchError('timeout');
  return e instanceof ImageFetchError ? e : new ImageFetchError('network');
}

const isHttps = (url: URL) => url.protocol === 'https:';

/** GET `target.url` from `target.address` (the pinned one), keeping the name. */
function request(
  target: { url: URL; address: string },
  signal: AbortSignal,
): Promise<Hop> {
  const { url, address } = target;
  const lib = isHttps(url) ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        host: address,
        family: isIP(address),
        port: url.port || (isHttps(url) ? 443 : 80),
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
      (res) => resolve(hopOf(res)),
    );
    req.on('error', (e) => reject(requestError(e, signal)));
    req.end();
  });
}

function readCapped(
  hop: Hop,
  limits: { maxBytes: number; signal: AbortSignal },
): Promise<Buffer> {
  const { body } = hop;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    body.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= limits.maxBytes) return void chunks.push(c);
      body.destroy();
      reject(new ImageFetchError('too_large'));
    });
    body.on('end', () => resolve(Buffer.concat(chunks)));
    body.on('error', () =>
      reject(
        new ImageFetchError(limits.signal.aborted ? 'timeout' : 'network'),
      ),
    );
  });
}

const isRedirect = (hop: Hop) =>
  hop.status >= 300 && hop.status < 400 && !!hop.location;

/** The next URL of a redirect hop, re-checked like the first. */
function redirectTarget(hop: Hop, from: URL, policy: Policy): URL {
  const next = parseImageUrl(
    new URL(hop.location ?? '', from).toString(),
    policy.allowPort,
  );
  if (!next) throw new ImageFetchError('url_invalid');
  return next;
}

const isImageType = (type: string) =>
  (FETCHABLE_IMAGE_TYPES as readonly string[]).includes(type);

/** Why a final (non-redirect) hop can't be an image, or null. */
function refusalOf(hop: Hop, maxBytes: number): ImageFetchError | null {
  if (hop.status < 200 || hop.status >= 300) {
    return new ImageFetchError(
      'http_error',
      hop.status >= 500 || hop.status === 429,
    );
  }
  if (!isImageType(hop.contentType)) return new ImageFetchError('wrong_type');
  if ((hop.contentLength ?? 0) > maxBytes) {
    return new ImageFetchError('too_large');
  }
  return null;
}

/** Follow redirects (each hop pinned and checked) to the image's response. */
async function finalHop(
  start: URL,
  policy: Policy,
  signal: AbortSignal,
): Promise<{ hop: Hop; url: URL }> {
  let url = start;
  for (let redirects = 0; ; redirects++) {
    if (signal.aborted) throw new ImageFetchError('timeout');
    const address = await pinnedAddress(url, policy);
    const hop = await request({ url, address }, signal);
    if (!isRedirect(hop)) return { hop, url };
    hop.body.destroy();
    if (redirects >= policy.maxRedirects) {
      throw new ImageFetchError('too_many_redirects');
    }
    url = redirectTarget(hop, url, policy);
  }
}

/** Fetch one image under every rule above. */
export async function safeFetchImage(
  raw: string,
  options: SafeFetchOptions = {},
): Promise<FetchedImage> {
  const policy = policyOf(options);
  const start = parseImageUrl(raw, policy.allowPort);
  if (!start) throw new ImageFetchError('url_invalid');
  const signal = AbortSignal.timeout(policy.timeoutMs);
  const { hop, url } = await finalHop(start, policy, signal);
  const refused = refusalOf(hop, policy.maxBytes);
  if (refused) {
    hop.body.destroy();
    throw refused;
  }
  const buffer = await readCapped(hop, { maxBytes: policy.maxBytes, signal });
  const type = sniffFetchedImage(buffer);
  if (type !== hop.contentType) throw new ImageFetchError('wrong_type');
  return { buffer, type, finalUrl: url.toString() };
}
