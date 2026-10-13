import {
  STAFF_AUTH_BASE_PATH,
  parseBusinessContext,
  parseBusinessRecord,
  type BusinessContextResponse,
} from '@ocopus/client-core';
import { isBusinessPalette, type BusinessPalette } from '@ocopus/domain/browser';

/**
 * Server half of the universal staff loads (TAURI-02). During SSR a
 * universal load calls the API on the page's own origin (`/api/…`,
 * `$lib/load/api.ts`); `handleFetch` sends exactly those requests to
 * `API_ORIGIN` with the caller's cookie and address, the way the old server
 * loads did through `$lib/server/api.ts`. Pure helpers, unit-tested.
 */

/** The API URL a same-origin `/api/…` load request really goes to, else null. */
export function loadApiTarget(url: URL, pageOrigin: string, apiOrigin: string): URL | null {
  if (url.origin !== pageOrigin) return null;
  // eslint-disable-next-line no-restricted-syntax -- matches API paths to forward them; calls nothing itself
  if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return null;
  return new URL(`${url.pathname}${url.search}`, apiOrigin);
}

/**
 * The headers to send to the API: the request's own, plus the caller's
 * cookie (only when the request sends credentials) and their address for the
 * API's per-IP limits. Nothing else from the browser request is forwarded.
 */
export function loadApiHeaders(
  request: Request,
  caller: { cookie: string | null; clientAddress: string | null },
): Headers {
  const headers = new Headers(request.headers);
  headers.delete('cookie');
  if (request.credentials !== 'omit' && caller.cookie) headers.set('cookie', caller.cookie);
  if (caller.clientAddress && !headers.has('x-forwarded-for')) {
    headers.set('x-forwarded-for', caller.clientAddress);
  }
  return headers;
}

/** Response headers a load may read during SSR (and so are serialized with it). */
const READABLE_HEADERS = new Set([
  'content-type',
  'content-length',
  'transfer-encoding',
  'retry-after',
]);

/** `filterSerializedResponseHeaders`: what openapi-fetch and `toApiError` read. */
export function serializedLoadHeader(name: string): boolean {
  return READABLE_HEADERS.has(name.toLowerCase());
}

const GET_SESSION = `${STAFF_AUTH_BASE_PATH}/get-session`;

/**
 * Better Auth's `get-session` body carries the session token. A response a
 * load reads during SSR is inlined into the HTML for hydration, so the token
 * is dropped first: the page never needs it (the cookie is HttpOnly for a
 * reason). Any other response passes through untouched.
 */
export async function withoutSessionToken(path: string, response: Response): Promise<Response> {
  if (path !== GET_SESSION || !response.ok) return response;
  let body: unknown;
  try {
    body = await response.clone().json();
  } catch {
    return response;
  }
  const session = (body as { session?: Record<string, unknown> } | null)?.session;
  if (!session || typeof session !== 'object' || !('token' in session)) return response;
  const { token: _token, ...rest } = session;
  void _token;
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(JSON.stringify({ ...(body as object), session: rest }), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const CONTEXT_PATH = /^\/api\/v1\/business\/slug\/[^/]+\/context$/;
const BUSINESS_PATH = /^\/api\/v1\/business\/[0-9a-f-]{36}$/i;

/**
 * The business palette a load just read, for the first response's
 * `<html data-palette>` (no flash): the tenant layout's context read, or the
 * setup wizard's business read, through the same parsers the loads use (so
 * the default applies the same way). Null for anything else.
 */
export async function paletteFromLoad(
  method: string,
  path: string,
  response: Response,
): Promise<BusinessPalette | null> {
  if (method !== 'GET' || !response.ok) return null;
  const context = CONTEXT_PATH.test(path);
  if (!context && !BUSINESS_PATH.test(path)) return null;
  try {
    const raw: unknown = await response.clone().json();
    const palette = context
      ? parseBusinessContext(raw as BusinessContextResponse).business.palette
      : parseBusinessRecord(raw).palette;
    return isBusinessPalette(palette) ? palette : null;
  } catch {
    return null;
  }
}
