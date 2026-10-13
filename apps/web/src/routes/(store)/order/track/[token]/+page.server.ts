import { ApiError, fetchTrackedOrder, trackingExpiredOf } from '@ocopus/client-core';
import { DEFAULT_BUSINESS_PALETTE } from '@ocopus/domain/browser';
import { adoptPalette, redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/**
 * The order tracker's first paint (PRD 06 §5.9). The token is the only
 * credential: no session is read. `Referrer-Policy: no-referrer` and
 * `noindex` are set for this path in `hooks.server.ts`.
 *
 * A link for an order that ended over 30 days ago answers 410 with the
 * business's name and slug only (BE-PUB-08): the page says the order is
 * closed and offers "Order again", with no items or bill.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  try {
    const order = await fetchTrackedOrder(serverStoreClient(event), event.params.token);
    return {
      order,
      missing: false,
      expired: null,
      unavailable: false,
      palette: adoptPalette(event.locals, order.business?.palette ?? DEFAULT_BUSINESS_PALETTE),
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const expired = trackingExpiredOf(err);
    if (expired) return { order: null, missing: false, expired, unavailable: false };
    if (err instanceof ApiError && err.status === 404) {
      return { order: null, missing: true, expired: null, unavailable: false };
    }
    if (err instanceof ApiError && err.code === 'BUSINESS_SUSPENDED') {
      return { order: null, missing: false, expired: null, unavailable: true };
    }
    return { order: null, missing: false, expired: null, unavailable: false };
  }
};
