import { ApiError, fetchBookingTracker } from '@ocopus/client-core';
import { redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import { adoptGuestLocale } from '$lib/server/guest-locale';
import type { PageServerLoad } from './$types';

/**
 * The booking tracker's first paint (`/b/<token>`, consumer-pages-plan v2
 * §8, CX12). The token is the only credential: no session is read, and
 * `hooks.server.ts` sends no referrer and `noindex` for this route. A wrong
 * or cleared link is one calm "not found" (the API answers the same 404
 * either way).
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  const lang = adoptGuestLocale(event, null);
  try {
    const booking = await fetchBookingTracker(serverStoreClient(event), event.params.token);
    return { booking, missing: false, ...lang };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const missing = err instanceof ApiError && err.status === 404;
    // The calm page, but HTTP 404 (QA-8 P3-6): `hooks.server.ts`.
    if (missing) event.locals.storeNotFound = true;
    return { booking: null, missing, ...lang };
  }
};
