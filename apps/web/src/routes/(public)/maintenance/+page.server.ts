import { fetchMaintenance } from '@ocopus/client-core';
import { serverPublicClient } from '$lib/server/display';
import type { PageServerLoad } from './$types';

/**
 * `/maintenance` first paint (public-display-tracking-brief §6.1): the
 * platform's message and expected end from the public status endpoint,
 * without cookies (a public route never reads a session). `no-store`, so a
 * cached page never says "we're back" or "down" from an old answer.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  const status = await fetchMaintenance(serverPublicClient(event)).catch(() => null);
  return {
    maintenance: status
      ? {
          on: status.on,
          message: status.message ?? null,
          until: status.until ?? null,
        }
      : null,
    checkedAt: status ? Date.now() : null,
  };
};
