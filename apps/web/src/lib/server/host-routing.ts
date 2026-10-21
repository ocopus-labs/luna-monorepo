import type { RequestEvent } from '@sveltejs/kit';
import { guestHostServes, toGuestPath, type HostKind } from '$lib/hosts';
import { forwardGuestApi, guestApiAllowed } from './guest-proxy';
import { forwardIngest, isIngestPath } from './ingest-proxy';

export interface HostRoutingConfig {
  readonly apiOrigin: string;
  readonly marketingUrl: string;
  readonly guestOrigin: string;
  /** `GUEST_REDIRECT=on`. */
  readonly guestRedirect: boolean;
  /** The `/ingest` upstream (PostHog plan §1.8), or null when this server doesn't forward it. */
  readonly ingestUpstream?: string | null;
  readonly fetch?: typeof fetch;
}

type RoutingEvent = Pick<RequestEvent, 'url' | 'request' | 'getClientAddress'> & {
  readonly route: { readonly id: string | null };
};

/**
 * Host routing (PR D1, domains-plan §3.3), the first thing `handle` does:
 *
 * - guest host: `/api/…` forwards the guest API allowlist to the API
 *   (`./guest-proxy`) and 404s the rest; `/` goes to the marketing site;
 *   only the guest pages render (`guestHostServes`); everything else (the
 *   staff app, sign-in, the order board) is a 404;
 * - app host with `GUEST_REDIRECT=on`: guest page URLs 301 to the same page
 *   on the guest origin (its short path where there is one);
 * - single origin: nothing, exactly as before.
 *
 * On every host, `/ingest/…` (product analytics, `./ingest-proxy`) is
 * forwarded to PostHog when keyed, else a 404.
 *
 * Returns the response to send, or null to carry on.
 */
export async function routeByHost(
  event: RoutingEvent,
  host: HostKind,
  config: HostRoutingConfig,
): Promise<Response | null> {
  const { pathname, search } = event.url;
  if (isIngestPath(pathname)) {
    if (!config.ingestUpstream) return notFound();
    return forwardIngest(event.request, event.url, {
      upstream: config.ingestUpstream,
      fetch: config.fetch,
    });
  }
  if (host === 'single') return null;
  if (host === 'guest') {
    // eslint-disable-next-line no-restricted-syntax -- matches API paths to forward them
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      if (!guestApiAllowed(pathname)) return notFound();
      return forwardGuestApi(event.request, event.url, {
        apiOrigin: config.apiOrigin,
        clientAddress: clientAddressOf(event),
        fetch: config.fetch,
      });
    }
    if (pathname === '/') return redirectTo(config.marketingUrl, 307);
    if (!guestHostServes(event.route.id)) return notFound();
    return null;
  }
  // The app host.
  if (!config.guestRedirect || !config.guestOrigin) return null;
  if (event.request.method !== 'GET' && event.request.method !== 'HEAD') return null;
  if (!event.route.id?.startsWith('/(store)/')) return null;
  return redirectTo(`${config.guestOrigin}${toGuestPath(`${pathname}${search}`)}`, 301);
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

function clientAddressOf(event: Pick<RequestEvent, 'getClientAddress'>): string | null {
  try {
    return event.getClientAddress();
  } catch {
    return null;
  }
}
