/**
 * `/ingest` (PostHog plan §1.8): the web build's same-origin path for
 * product analytics, forwarded to PostHog Cloud EU (`POSTHOG_INGEST_UPSTREAM`).
 * Same-origin keeps the SDK off third-party hosts (no CSP exception, fewer
 * blocked requests) and lets this server strip what PostHog doesn't need:
 *
 * - only PostHog's capture paths (`/e`, `/i/v0/e`, `/batch`, `/s`, `/flags`),
 *   POST (and GET for `/flags`); anything else is a 404;
 * - request headers are an allowlist (content type and encoding, accept,
 *   user agent): no cookie, no authorization, no forwarded or real-IP
 *   header, so PostHog never sees the staff session or the client address;
 * - bodies over 2 MB are refused (413), streamed otherwise; 5 s upstream
 *   timeout (504);
 * - the response loses every `Set-Cookie` and is never cached.
 *
 * Pure helpers plus one `fetch`; `host-routing.ts` wires it for the app and
 * guest hosts. `POSTHOG_INGEST_PROXY=off` (an edge proxy answers instead) or
 * no `PUBLIC_POSTHOG_KEY` and `/ingest` is a 404.
 */

export const INGEST_PREFIX = '/ingest';
export const INGEST_MAX_BYTES = 2 * 1024 * 1024;
export const INGEST_TIMEOUT_MS = 5_000;

const PATHS = ['/e', '/i/v0/e', '/batch', '/s', '/flags'];

/** Whether `pathname` is under `/ingest`. */
export function isIngestPath(pathname: string): boolean {
  return pathname === INGEST_PREFIX || pathname.startsWith(`${INGEST_PREFIX}/`);
}

/** The upstream path for an allowed `/ingest/…` request and method, else null. */
export function ingestTarget(pathname: string, method: string): string | null {
  if (!isIngestPath(pathname)) return null;
  if (/(^|\/)\.\.?(\/|$)|%2e|%2f|%5c|\\/i.test(pathname)) return null;
  const rest = pathname.slice(INGEST_PREFIX.length);
  const bare = rest.replace(/\/$/, '');
  if (!PATHS.includes(bare)) return null;
  if (method === 'POST') return rest;
  if (method === 'GET' && bare === '/flags') return rest;
  return null;
}

const FORWARDED_REQUEST_HEADERS = ['content-type', 'content-encoding', 'accept', 'user-agent'];

/** The headers PostHog gets: the allowlist only. */
export function ingestRequestHeaders(request: Headers): Headers {
  const out = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const v = request.get(name);
    if (v) out.set(name, v);
  }
  return out;
}

const KEPT_RESPONSE_HEADERS = ['content-type'];

/** The browser's copy of PostHog's response headers: no cookies, never cached. */
export function ingestResponseHeaders(upstream: Headers): Headers {
  const out = new Headers();
  for (const name of KEPT_RESPONSE_HEADERS) {
    const v = upstream.get(name);
    if (v) out.set(name, v);
  }
  out.set('cache-control', 'no-store');
  return out;
}

function plain(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** A body stream that errors once more than `max` bytes went through. */
function capped(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) controller.error(new RangeError('ingest body too large'));
        else controller.enqueue(chunk);
      },
    }),
  );
}

export interface IngestOptions {
  readonly upstream: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

/** Forward one `/ingest/…` request, or answer 404/413/502/504. */
export async function forwardIngest(
  request: Request,
  url: URL,
  opts: IngestOptions,
): Promise<Response> {
  const path = ingestTarget(url.pathname, request.method);
  if (!path) return plain(404, 'Not found');
  const max = opts.maxBytes ?? INGEST_MAX_BYTES;
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > max) return plain(413, 'Payload too large');
  const target = new URL(`${path}${url.search}`, opts.upstream);
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(opts.timeoutMs ?? INGEST_TIMEOUT_MS),
  ]);
  const hasBody = request.method === 'POST' && request.body;
  let upstream: Response;
  try {
    upstream = await (opts.fetch ?? fetch)(target, {
      method: request.method,
      headers: ingestRequestHeaders(request.headers),
      redirect: 'manual',
      credentials: 'omit',
      signal,
      ...(hasBody ? { body: capped(request.body!, max), duplex: 'half' } : {}),
    } as RequestInit);
  } catch (e) {
    if (e instanceof RangeError || (e as { cause?: unknown })?.cause instanceof RangeError) {
      return plain(413, 'Payload too large');
    }
    const timedOut = (e as { name?: string })?.name === 'TimeoutError';
    return plain(timedOut ? 504 : 502, timedOut ? 'Upstream timeout' : 'Bad gateway');
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: ingestResponseHeaders(upstream.headers),
  });
}
