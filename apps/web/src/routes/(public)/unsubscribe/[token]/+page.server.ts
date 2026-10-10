import { ApiError, fetchUnsubscribe } from '@ocopus/client-core';
import { adoptPalette, serverStoreClient } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/**
 * The unsubscribe link's first paint (customers-brief §5.8). Public: the
 * token is the only credential and no session is read. GET only reads, so a
 * mail scanner prefetching the link changes nothing; the button posts.
 * `Referrer-Policy: no-referrer` and `noindex` are set in `hooks.server.ts`.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  try {
    const view = await fetchUnsubscribe(serverStoreClient(event), event.params.token);
    adoptPalette(event.locals, view.palette);
    return { view, invalid: false, failed: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404)
      return { view: null, invalid: true, failed: false };
    return { view: null, invalid: false, failed: true };
  }
};
