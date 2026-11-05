import { ApiError, fetchPublicStatement } from '@ocopus/client-core';
import { redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import { adoptGuestLocale } from '$lib/server/guest-locale';
import type { PageServerLoad } from './$types';

/**
 * The customer's statement link (RX-69 dues reminders): `/s/<token>` on the
 * guest host, `/statement/<token>` on a single origin. The token is the only
 * credential: no session is read, and `hooks.server.ts` sends no referrer and
 * `noindex` for this route. A wrong, expired, replaced or cleared link is one
 * calm "not found" (the API answers the same 404, `STATEMENT_LINK_NOT_FOUND`,
 * for all of them), sent as HTTP 404. The page follows the device's language.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  const lang = adoptGuestLocale(event, null);
  try {
    const statement = await fetchPublicStatement(serverStoreClient(event), event.params.token);
    return { statement, missing: false, ...lang };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const missing =
      err instanceof ApiError && (err.status === 404 || err.code === 'STATEMENT_LINK_NOT_FOUND');
    // The calm page, but HTTP 404 (QA-8 P3-6): `hooks.server.ts`.
    if (missing) event.locals.storeNotFound = true;
    // Otherwise unreachable: the page loads the statement in the browser and retries.
    return { statement: null, missing, ...lang };
  }
};
