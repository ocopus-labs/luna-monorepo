import { ApiError, fetchTrackedOrder, trackingExpiredOf } from '@ocopus/client-core';
import { adoptStorefrontTheme, redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import { adoptGuestLocale } from '$lib/server/guest-locale';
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
      // The business's guest page theme (GC2; the slice falls back to its palette).
      ...adoptStorefrontTheme(event.locals, order.storefront.theme),
      // The guest's language among the business's (i18n PR 4): the cookie
      // from checkout carries it over.
      ...adoptGuestLocale(event, order.storefront.languages),
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const expired = trackingExpiredOf(err);
    const lang = adoptGuestLocale(event, null);
    if (expired) return { order: null, missing: false, expired, unavailable: false, ...lang };
    if (err instanceof ApiError && err.status === 404) {
      // The calm page, but HTTP 404 (QA-8 P3-6): `hooks.server.ts`.
      event.locals.storeNotFound = true;
      return { order: null, missing: true, expired: null, unavailable: false, ...lang };
    }
    if (err instanceof ApiError && err.code === 'BUSINESS_SUSPENDED') {
      return { order: null, missing: false, expired: null, unavailable: true, ...lang };
    }
    return { order: null, missing: false, expired: null, unavailable: false, ...lang };
  }
};
