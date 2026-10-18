import type { Handle, HandleFetch, RequestEvent, ServerInit } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { DEFAULT_BUSINESS_PALETTE, isBusinessPalette } from '@ocopus/domain/browser';
import { serverConfig } from '$lib/server/env';
import { forwardGuestApi, guestApiAllowed } from '$lib/server/guest-proxy';
import { rememberWorkspace } from '$lib/server/launch';
import { hostConfig } from '$lib/host-config';
import { guestHostServes, resolveHost, toGuestPath, type HostKind } from '$lib/hosts';
import {
  loadApiHeaders,
  loadApiTarget,
  paletteFromLoad,
  serializedLoadHeader,
  withoutSessionToken,
} from '$lib/server/load-fetch';
import { IS_SPA } from '$lib/platform';

/** Fail fast on a bad environment (FND-FR-101): the server refuses to start. */
export const init: ServerInit = () => {
  // The SPA build has no server: this only runs while writing its fallback
  // page, and its env is checked by `svelte.config.js` instead.
  if (!IS_SPA) serverConfig();
};

/**
 * No session lookup here on purpose: `public` routes must never consult the
 * staff session (FND-FR-20). Each route group's layout does its own check.
 */
export const handle: Handle = async ({ event, resolve }) => {
  // The SPA build only runs this to write its fallback page: leave app.html's
  // placeholders for the inline theme bootstrap, which picks the device's
  // last palette (TAURI-02; there is no server to paint it).
  if (IS_SPA) return resolve(event);
  // Guest domain (PR D1): only the guest pages and the guest API live there;
  // the app host can hand guest URLs over to it. Single origin: no-op.
  const host = resolveHost(event.url, hostConfig()).kind;
  const routed = await routeByHost(event, host);
  if (routed) return routed;
  // Dev only: ?palette= previews a palette on any page (design reviews).
  const asked = dev ? event.url.searchParams.get('palette') : null;
  if (isBusinessPalette(asked)) event.locals.palette = asked;
  // The installed app's /launch reopens this workspace and surface
  // (pwa-brief §4.2); client navigations report through POST /launch/remember.
  // Never on the guest host: it has no workspace.
  if (event.request.method === 'GET' && !event.isDataRequest && host !== 'guest') {
    rememberWorkspace(event.cookies, event.url.pathname);
  }
  const response = await resolve(event, {
    // What openapi-fetch reads off a response a universal load fetched.
    filterSerializedResponseHeaders: serializedLoadHeader,
    // The business palette (captured from the tenant and setup loads' API
    // reads in `handleFetch`) paints the first response, so it never
    // flashes; everything else uses the default.
    transformPageChunk: ({ html }) =>
      html
        .replace('%ocopus.palette%', event.locals.palette ?? DEFAULT_BUSINESS_PALETTE)
        .replace(
          '%ocopus.surface%',
          event.locals.surfaceTheme ? `data-surface-theme="${event.locals.surfaceTheme}"` : '',
        ),
  });
  response.headers.set('x-content-type-options', 'nosniff');
  const path = event.url.pathname;
  // By route id as well as path: on the guest host the store pages have
  // short paths (`/track/<token>`, `/<slug>/<table>`).
  const routeId = event.route.id ?? '';
  const isStore = routeId.startsWith('/(store)/');
  // Tracking tokens are bearer secrets (PRD 06 §8, PRD 19 PUB-FR-03): no
  // referrer leaves the tracker, and no store page is indexed.
  // Unsubscribe links are the same kind of bearer token (customers-brief §5.8).
  // The public order board sends no referrer and isn't indexed either
  // (public-display-tracking-brief §7.5).
  const isBoard = path.startsWith('/display/');
  // The waitlist tracker's token is a bearer secret too (§7.4, §7.5).
  const isWaitlist = path.startsWith('/waitlist/track/');
  const isTracker =
    path.startsWith('/order/track/') ||
    routeId === '/(store)/order/track/[token]' ||
    // A printed short code opens a table: it isn't sent on either.
    routeId === '/(store)/t/[code]' ||
    path.startsWith('/unsubscribe/') ||
    isBoard ||
    isWaitlist;
  response.headers.set(
    'referrer-policy',
    isTracker ? 'no-referrer' : 'strict-origin-when-cross-origin',
  );
  if (
    isStore ||
    path.startsWith('/order/') ||
    path.startsWith('/order-online/') ||
    path.startsWith('/unsubscribe/') ||
    isBoard ||
    isWaitlist ||
    // Nothing on the guest host is indexed yet (per-host robots is D3).
    host === 'guest'
  ) {
    response.headers.set('x-robots-tag', 'noindex');
  }
  response.headers.set('x-frame-options', 'DENY');
  return response;
};

/**
 * Host routing (PR D1, domains-plan §3.3), before anything else:
 *
 * - guest host: `/api/…` forwards the guest API allowlist to the API
 *   (`$lib/server/guest-proxy`) and 404s the rest; `/` goes to the marketing
 *   site; only the guest pages render (`guestHostServes`), everything else
 *   (the staff app, sign-in, the board) is a 404;
 * - app host with `GUEST_REDIRECT=on`: guest page URLs 301 to the same page
 *   on the guest origin (short path where there is one);
 * - single origin: nothing.
 *
 * Returns the response to send, or null to carry on.
 */
async function routeByHost(event: RequestEvent, host: HostKind): Promise<Response | null> {
  if (host === 'single') return null;
  const { pathname, search } = event.url;
  if (host === 'guest') {
    // eslint-disable-next-line no-restricted-syntax -- matches API paths to forward them
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      if (!guestApiAllowed(pathname)) return notFound();
      return forwardGuestApi(event.request, event.url, {
        apiOrigin: serverConfig().apiOrigin,
        clientAddress: clientAddressOf(event),
      });
    }
    if (pathname === '/') return redirectTo(serverConfig().marketingUrl, 307);
    if (!guestHostServes(event.route.id)) return notFound();
    return null;
  }
  // The app host.
  const config = serverConfig();
  if (config.serverEnv.GUEST_REDIRECT !== 'on') return null;
  if (event.request.method !== 'GET' && event.request.method !== 'HEAD') return null;
  if (!event.route.id?.startsWith('/(store)/')) return null;
  const guestOrigin = hostConfig().guestOrigin;
  return redirectTo(`${guestOrigin}${toGuestPath(`${pathname}${search}`)}`, 301);
}

function notFound(): Response {
  return new Response('Not found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'x-robots-tag': 'noindex' },
  });
}

function redirectTo(location: string, status: 301 | 307): Response {
  return new Response(null, { status, headers: { location } });
}

function clientAddressOf(event: RequestEvent): string | null {
  try {
    return event.getClientAddress();
  } catch {
    return null;
  }
}

/**
 * Universal staff loads during SSR (TAURI-02) call the API on the page's own
 * origin (`/api/…`, `$lib/load/api.ts`). Exactly those requests go to
 * `API_ORIGIN` with only the caller's cookie and address, as the old server
 * loads did (FND-FR-104). The session token is stripped from `get-session`
 * before SvelteKit inlines the response for hydration, and the tenant
 * context's palette is kept for the first paint. Every other fetch passes
 * through untouched.
 */
export const handleFetch: HandleFetch = async ({ event, request, fetch }) => {
  const url = new URL(request.url);
  const target = loadApiTarget(url, event.url.origin, serverConfig().apiOrigin);
  if (!target) return fetch(request);
  const headers = loadApiHeaders(request, {
    cookie: event.request.headers.get('cookie'),
    clientAddress: clientAddressOf(event),
  });
  const response = await fetch(new Request(target, { ...requestInit(request), headers }));
  const palette = await paletteFromLoad(request.method, url.pathname, response);
  if (palette) event.locals.palette = palette;
  return withoutSessionToken(url.pathname, response);
};

/** A request's init minus its URL (body, method, signal, credentials). */
function requestInit(request: Request): RequestInit & { duplex?: 'half' } {
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  return {
    method: request.method,
    signal: request.signal,
    credentials: request.credentials,
    ...(hasBody ? { body: request.body, duplex: 'half' as const } : {}),
  };
}
