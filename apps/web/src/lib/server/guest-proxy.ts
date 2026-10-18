/* eslint-disable no-restricted-syntax -- matches the guest API paths to forward them; calls none itself */
/**
 * The guest host's same-origin API (PR D1, domains-plan §3.4). Guest pages
 * on the guest domain call `/api/…` on their own origin and this server
 * forwards the guest API (and nothing else) to the API, so:
 *
 * - the customer's session cookie is first-party and **host-only** on the
 *   guest host (`Domain=` is dropped from every `Set-Cookie`), never shared
 *   with the app's parent domain;
 * - no staff route, staff cookie or staff auth handler is reachable from the
 *   guest host;
 * - the API sees the guest's own address for its per-IP limits and QR
 *   anti-abuse (`x-forwarded-for` = this server's view of the client, and
 *   every client-supplied address header dropped).
 *
 * Pure helpers, unit-tested; `hooks.server.ts` wires them.
 */

/**
 * What the guest pages call: customer Better Auth, the customer account
 * routes, online ordering, the public QR/table/tracker/privacy routes, the
 * public privacy request form (linked from the guest privacy notice) and the
 * maintenance status.
 */
const ALLOWED_PREFIXES = [
  '/api/customer-auth/',
  '/api/v1/customer-auth/',
  '/api/v1/order-online/',
  '/api/v1/public/',
  '/api/v1/privacy/requests',
] as const;
const ALLOWED_EXACT = new Set(['/api/v1/maintenance']);

/** True when the guest host forwards this API path. */
export function guestApiAllowed(pathname: string): boolean {
  // A dot segment or an encoded slash could climb out of an allowed prefix
  // on the API side; refuse anything that isn't a plain path.
  if (/(^|\/)\.\.?(\/|$)|%2e|%2f|%5c|\\/i.test(pathname)) return false;
  if (ALLOWED_EXACT.has(pathname)) return true;
  return ALLOWED_PREFIXES.some((prefix) =>
    prefix.endsWith('/')
      ? pathname.startsWith(prefix)
      : pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/** Customer cookies (`customer.*`, `__Secure-customer.*`) and the QR device id. */
function isGuestCookie(name: string): boolean {
  return name.startsWith('customer.') || name.startsWith('__Secure-customer.') || name === 'qr_did';
}

/** The `Cookie` header with only the guest cookies, or null. */
export function guestCookieHeader(cookie: string | null): string | null {
  if (!cookie) return null;
  const kept = cookie
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      const eq = part.indexOf('=');
      return eq > 0 && isGuestCookie(part.slice(0, eq).trim());
    });
  return kept.length ? kept.join('; ') : null;
}

/** Request headers never passed on: hop-by-hop, and every address claim. */
const DROPPED_REQUEST_HEADERS = [
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authorization',
  'te',
  'trailer',
  'content-length',
  'cookie',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'cf-connecting-ip',
  'true-client-ip',
  'x-resolved-client-ip',
  'authorization',
  // A table menu's URL carries its QR token (`?t=`): never pass it on.
  'referer',
];

/** The headers the API gets for a forwarded guest request. */
export function guestForwardHeaders(
  request: Request,
  caller: { clientAddress: string | null; protocol: string; host: string },
): Headers {
  const headers = new Headers(request.headers);
  for (const name of DROPPED_REQUEST_HEADERS) headers.delete(name);
  // Device-signed requests are the staff apps'; a guest page never sends one.
  for (const name of [...headers.keys()]) {
    if (name.startsWith('x-ocopus-device')) headers.delete(name);
  }
  const cookie = guestCookieHeader(request.headers.get('cookie'));
  if (cookie) headers.set('cookie', cookie);
  if (caller.clientAddress) headers.set('x-forwarded-for', caller.clientAddress);
  headers.set('x-forwarded-proto', caller.protocol.replace(/:$/, ''));
  headers.set('x-forwarded-host', caller.host);
  return headers;
}

/** A `Set-Cookie` value without its `Domain` attribute (host-only). */
export function hostOnlyCookie(setCookie: string): string {
  return setCookie
    .split(';')
    .filter((attr) => !/^\s*domain\s*=/i.test(attr))
    .join(';');
}

/** Response headers never passed back to the browser. */
const DROPPED_RESPONSE_HEADERS = [
  'connection',
  'keep-alive',
  'transfer-encoding',
  // fetch already decoded the body, so its encoding and length are stale.
  'content-encoding',
  'content-length',
  'set-cookie',
  // The API's CORS answer is for cross-origin callers; this is same-origin.
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-expose-headers',
];

/**
 * The browser's copy of an API response's headers: only guest cookies, made
 * host-only; and nothing cached by a shared cache in front of the guest
 * domain unless the API said so (guest answers carry contact details).
 */
export function guestResponseHeaders(upstream: Headers): Headers {
  const headers = new Headers(upstream);
  for (const name of DROPPED_RESPONSE_HEADERS) headers.delete(name);
  for (const cookie of upstream.getSetCookie()) {
    const name = cookie.slice(0, Math.max(0, cookie.indexOf('='))).trim();
    if (isGuestCookie(name)) headers.append('set-cookie', hostOnlyCookie(cookie));
  }
  if (!headers.has('cache-control')) headers.set('cache-control', 'private, no-store');
  return headers;
}

/**
 * Forward one guest API request to `apiOrigin`. Redirects are passed through
 * (Google sign-in's callback answers with one), never followed here.
 */
export async function forwardGuestApi(
  request: Request,
  url: URL,
  options: { apiOrigin: string; clientAddress: string | null; fetch?: typeof fetch },
): Promise<Response> {
  const target = new URL(`${url.pathname}${url.search}`, options.apiOrigin);
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  let upstream: Response;
  try {
    upstream = await (options.fetch ?? fetch)(target, {
      method: request.method,
      headers: guestForwardHeaders(request, {
        clientAddress: options.clientAddress,
        protocol: url.protocol,
        host: url.host,
      }),
      redirect: 'manual',
      signal: request.signal,
      ...(hasBody ? { body: request.body, duplex: 'half' } : {}),
    } as RequestInit);
  } catch {
    // The API is down or the guest went away: the same JSON shape a client
    // reads for any API error, never an HTML page (nothing logged here).
    return new Response(
      JSON.stringify({
        statusCode: 502,
        message: ['We can’t reach the restaurant right now.'],
        error: 'Bad Gateway',
      }),
      { status: 502, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
    );
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: guestResponseHeaders(upstream.headers),
  });
}
