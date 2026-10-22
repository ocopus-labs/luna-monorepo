import { ApiError, fetchRiderJob } from '@ocopus/client-core';
import { redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import { adoptGuestLocale } from '$lib/server/guest-locale';
import type { PageServerLoad } from './$types';

/**
 * The rider link's first paint (CX7, plan §4.9): `/r/<token>` on the guest
 * host, `/rider/<token>` on a single origin. The token is the only
 * credential: no session is read. `no-store` here; `Referrer-Policy:
 * no-referrer` and `noindex` in `hooks.server.ts`. The page follows the
 * device's language (any of en/hi/mr), not a business's guest languages.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  const lang = adoptGuestLocale(event, null);
  try {
    const job = await fetchRiderJob(serverStoreClient(event), event.params.token);
    return { job, state: 'ok' as const, businessName: job.business.name, ...lang };
  } catch (err) {
    redirectOnMaintenance(err, event);
    if (err instanceof ApiError && err.code === 'RIDER_LINK_EXPIRED') {
      const name = (err.details as { business?: { name?: unknown } } | undefined)?.business?.name;
      return { job: null, state: 'expired' as const, businessName: typeof name === 'string' ? name : null, ...lang };
    }
    if (err instanceof ApiError && (err.status === 404 || err.code === 'RIDER_LINK_NOT_FOUND')) {
      return { job: null, state: 'missing' as const, businessName: null, ...lang };
    }
    if (err instanceof ApiError && (err.code === 'BUSINESS_SUSPENDED' || err.status === 403)) {
      return { job: null, state: 'unavailable' as const, businessName: null, ...lang };
    }
    // Unreachable: the page loads the job in the browser and retries.
    return { job: null, state: 'retry' as const, businessName: null, ...lang };
  }
};
