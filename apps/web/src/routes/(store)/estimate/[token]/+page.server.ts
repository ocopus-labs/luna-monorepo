import { ApiError, fetchPublicEstimate } from '@ocopus/client-core';
import { redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import { adoptGuestLocale } from '$lib/server/guest-locale';
import type { PageServerLoad } from './$types';

/**
 * An estimate's share link (RX-70): `/e/<token>` on the guest host,
 * `/estimate/<token>` on a single origin. The token is the only credential:
 * no session is read, and `hooks.server.ts` sends no referrer and `noindex`
 * for this route. A wrong, expired or replaced link is one calm "not found"
 * (the API answers the same 404, `ESTIMATE_LINK_NOT_FOUND`), sent as HTTP
 * 404. The page follows the device's language.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  const lang = adoptGuestLocale(event, null);
  try {
    const estimate = await fetchPublicEstimate(serverStoreClient(event), event.params.token);
    return { estimate, missing: false, ...lang };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const missing =
      err instanceof ApiError && (err.status === 404 || err.code === 'ESTIMATE_LINK_NOT_FOUND');
    if (missing) event.locals.storeNotFound = true;
    return { estimate: null, missing, ...lang };
  }
};
