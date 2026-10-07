import { ApiError, fetchTrackedOrder } from '@ocopus/client-core';
import { adoptPalette, serverStoreClient } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/**
 * The order tracker's first paint (PRD 06 §5.9). The token is the only
 * credential: no session is read. `Referrer-Policy: no-referrer` and
 * `noindex` are set for this path in `hooks.server.ts`.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  try {
    const order = await fetchTrackedOrder(serverStoreClient(event), event.params.token);
    return { order, missing: false, palette: adoptPalette(event.locals, order.business?.palette ?? 'ledger') };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { order: null, missing: true };
    return { order: null, missing: false };
  }
};
