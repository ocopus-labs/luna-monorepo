import { browser } from '$app/environment';
import {
  createPublicClient,
  createStaffAuth,
  createStaffClient,
  type PolicyClient,
  type StaffAuth,
} from '@ocopus/client-core';
import { apiFetch, browserApiBase } from '$lib/session/transport';

/** What a universal load needs from its event. */
export interface LoadApiEvent {
  fetch: typeof fetch;
  url: URL;
}

export interface LoadApi {
  staff: PolicyClient;
  auth: StaffAuth;
  /** Anonymous: never sends the session (the `/maintenance` page). */
  public: PolicyClient;
}

/**
 * The origin a universal load calls the API on.
 *
 * - Browser: `PUBLIC_API_BASE` (`''` = same origin), like every other
 *   browser call.
 * - Server (the first SSR request): always the page's own origin, `/api/…`.
 *   `handleFetch` (`hooks.server.ts`, `$lib/server/load-fetch.ts`) rewrites
 *   exactly those requests to `API_ORIGIN` and forwards only the caller's
 *   cookie and address, as `$lib/server/api.ts` did for the old server
 *   loads (FND-FR-104). Same-origin `/api/…` never reaches a SvelteKit route,
 *   so no other server fetch is affected.
 */
export function loadApiBase(url: URL, isBrowser: boolean = browser): string {
  return isBrowser ? browserApiBase() : url.origin;
}

/**
 * API clients for a universal `+layout.ts` / `+page.ts` load (TAURI-02).
 * They go through SvelteKit's `fetch`, so a response read during SSR is
 * inlined into the page and not fetched again on hydration, and through the
 * bearer transport in the SPA build when the API is cross-origin. No 401
 * policy: the load decides (sign-in redirect, retry screen) itself.
 */
export function loadApi(event: LoadApiEvent): LoadApi {
  const baseUrl = loadApiBase(event.url);
  const doFetch = (browser ? apiFetch(event.fetch) : undefined) ?? event.fetch;
  return {
    staff: createStaffClient({ baseUrl, fetch: doFetch }),
    auth: createStaffAuth({ baseUrl, fetch: doFetch }),
    public: createPublicClient({ baseUrl, fetch: doFetch }),
  };
}
