import { ApiError, fetchTrackedReceipt, trackingExpiredOf } from '@ocopus/client-core';
import { adoptStorefrontTheme, redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import { adoptGuestLocale } from '$lib/server/guest-locale';
import type { PageServerLoad } from './$types';

/**
 * The printable receipt / tax invoice (CX4, consumer-pages-plan v2 §4.15):
 * `/track/<token>/receipt` on the guest host. Server-rendered from
 * `GET public/order/track/:token/receipt`, so "Print" and "Save as PDF" work
 * at once. The token is the only credential, exactly as for the tracker: no
 * session is read; `no-referrer`, `noindex` and `no-store` like the tracker
 * (`hooks.server.ts`). An expired link says the order is closed; an unknown
 * one is not found.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  try {
    const receipt = await fetchTrackedReceipt(serverStoreClient(event), event.params.token);
    return {
      receipt,
      state: 'ok' as const,
      ...adoptStorefrontTheme(event.locals, receipt.storefront.theme),
      ...adoptGuestLocale(event, receipt.storefront.languages),
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const lang = adoptGuestLocale(event, null);
    if (trackingExpiredOf(err)) return { receipt: null, state: 'expired' as const, ...lang };
    if (err instanceof ApiError && err.status === 404) {
      return { receipt: null, state: 'missing' as const, ...lang };
    }
    if (err instanceof ApiError && err.code === 'BUSINESS_SUSPENDED') {
      return { receipt: null, state: 'unavailable' as const, ...lang };
    }
    return { receipt: null, state: 'error' as const, ...lang };
  }
};
