import type { Handle, HandleFetch, RequestEvent, ServerInit } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { DEFAULT_BUSINESS_PALETTE, isBusinessPalette } from '@ocopus/domain/browser';
import { loadErrorMessages } from '@ocopus/client-core';
import { paraglideMiddleware } from '@ocopus/i18n/server';
import { serverConfig } from '$lib/server/env';
import { ingestUpstream } from '$lib/env-schema';
import { routeByHost } from '$lib/server/host-routing';
import { rememberWorkspace } from '$lib/server/launch';
import { withAdminLocale } from '$lib/server/admin-locale';
import { hostConfig } from '$lib/host-config';
import { resolveHost } from '$lib/hosts';
import {
  loadApiHeaders,
  loadApiTarget,
  paletteFromLoad,
  serializedLoadHeader,
  withoutSessionToken,
} from '$lib/server/load-fetch';
import { IS_SPA } from '$lib/platform';
import { guestRootAttributes } from '$lib/store/guest-theme';

/** The Guest pages preview frame, the one page this app frames itself (GC3). */
const GUEST_PREVIEW_ROUTE = '/(protected)/[business]/[slug]/settings/guest-pages/preview';

/** Fail fast on a bad environment (FND-FR-101): the server refuses to start. */
export const init: ServerInit = async () => {
  // The SPA build has no server: this only runs while writing its fallback
  // page, and its env is checked by `svelte.config.js` instead.
  if (!IS_SPA) serverConfig();
  // API error sentences for server-rendered error states (i18n §3.4).
  await loadErrorMessages();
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
  const config = serverConfig();
  const routed = await routeByHost(event, host, {
    apiOrigin: config.apiOrigin,
    marketingUrl: config.marketingUrl,
    guestOrigin: hostConfig().guestOrigin,
    guestRedirect: config.serverEnv.GUEST_REDIRECT === 'on',
    ingestUpstream: ingestUpstream(config.publicEnv, config.serverEnv),
  });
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
  // The UI language (i18n-plan §3.2): the `ocopus-locale` cookie the browser
  // keeps in step with its resolved language, so the first paint is already
  // in it. Messages rendered during this request read it from Paraglide's
  // per-request AsyncLocalStorage, never a global. The admin console renders
  // in English whatever the cookie says (`withAdminLocale`).
  const response = await paraglideMiddleware(event.request, ({ locale }) =>
    withAdminLocale(resolve)(event, {
      // What openapi-fetch reads off a response a universal load fetched.
      filterSerializedResponseHeaders: serializedLoadHeader,
      // The business palette (captured from the tenant and setup loads' API
      // reads in `handleFetch`) paints the first response, so it never
      // flashes; everything else uses the default.
      transformPageChunk: ({ html }) =>
        html
          // A guest page's load picks its own language (i18n PR 4).
          .replace('%ocopus.lang%', event.locals.locale ?? locale)
          .replace('%ocopus.palette%', event.locals.palette ?? DEFAULT_BUSINESS_PALETTE)
          .replace(
            '%ocopus.surface%',
            [
              event.locals.surfaceTheme ? `data-surface-theme="${event.locals.surfaceTheme}"` : '',
              // A guest page's accent, forced mode and heading font (GC2):
              // numerals and enums only, built by `guestRootAttributes`.
              guestRootAttributes(event.locals.guestTheme),
            ]
              .filter(Boolean)
              .join(' '),
          ),
    }),
  );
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
  // On the guest host its short path is `/w/<token>` (CX3): match the route too.
  const isWaitlist =
    path.startsWith('/waitlist/track/') || routeId === '/(public)/waitlist/track/[token]';
  const isTracker =
    path.startsWith('/order/track/') ||
    routeId === '/(store)/order/track/[token]' ||
    // CX4: its printable receipt (`/track/<token>/receipt` on the guest host).
    routeId === '/(store)/order/track/[token]/receipt' ||
    // A printed short code opens a table: it isn't sent on either.
    routeId === '/(store)/t/[code]' ||
    // CX7: the rider link's token is a bearer secret (`/r/<token>`, `/rider/<token>`).
    routeId === '/(store)/rider/[token]' ||
    // CX12: the booking tracker's token is a bearer secret (`/b/<token>`, `/booking/<token>`).
    routeId === '/(store)/booking/[token]' ||
    // RX-69: the customer's statement link (`/s/<token>`, `/statement/<token>`).
    routeId === '/(store)/statement/[token]' ||
    // RX-70: an estimate's share link (`/e/<token>`, `/estimate/<token>`).
    routeId === '/(store)/estimate/[token]' ||
    path.startsWith('/unsubscribe/') ||
    // The emailed data-export link (its token is in the fragment, but the
    // page still sends no referrer and isn't indexed).
    path.startsWith('/export-link/') ||
    isBoard ||
    isWaitlist;
  response.headers.set(
    'referrer-policy',
    isTracker
      ? 'no-referrer'
      : // A table menu's URL carries its QR token (`?t=`): only the origin
        // ever goes out as a referrer, even to its own server.
        isStore
        ? 'strict-origin'
        : 'strict-origin-when-cross-origin',
  );
  if (
    isStore ||
    path.startsWith('/order/') ||
    path.startsWith('/order-online/') ||
    path.startsWith('/unsubscribe/') ||
    path.startsWith('/export-link/') ||
    isBoard ||
    isWaitlist ||
    // Nothing on the guest host is indexed yet (per-host robots is D3).
    host === 'guest'
  ) {
    response.headers.set('x-robots-tag', 'noindex');
  }
  // Settings › Guest pages frames its own preview page (GC3): same origin only.
  response.headers.set('x-frame-options', routeId === GUEST_PREVIEW_ROUTE ? 'SAMEORIGIN' : 'DENY');
  // A guest page for a slug that doesn't exist (`/login`, `/admin` on the
  // guest host read as store slugs) keeps its "We couldn't find this
  // restaurant" page but answers 404, so nothing caches or indexes it as a
  // page (guest domain D1 follow-up). Data requests keep 200 for the client.
  if (event.locals.storeNotFound && !event.isDataRequest && response.status === 200) {
    return new Response(response.body, {
      status: 404,
      statusText: 'Not Found',
      headers: response.headers,
    });
  }
  return response;
};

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
