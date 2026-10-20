import { ApiError, fetchGuestPrivacy } from '@ocopus/client-core';
import { adoptStorefrontTheme, redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import { adoptGuestLocale } from '$lib/server/guest-locale';
import type { PageServerLoad } from './$types';

/**
 * The guest notice Luna hosts for one restaurant (compliance PR-5), linked
 * from the one-line notice under every guest contact field. Public, no
 * session; cacheable for a few minutes (it only changes when the owner edits
 * the privacy contact).
 */
export const load: PageServerLoad = async (event) => {
  // Per device since i18n PR 4: the language follows the guest's cookie and
  // browser, so a shared cache must never hand one guest's to another.
  event.setHeaders({ 'cache-control': 'private, max-age=300' });
  try {
    const notice = await fetchGuestPrivacy(serverStoreClient(event), event.params.slug);
    // The restaurant's guest page theme (GC2), like its other guest pages.
    return {
      notice,
      state: 'ok' as const,
      ...adoptStorefrontTheme(event.locals, notice.storefront.theme),
      // The notice in the guest's language, among the business's (i18n PR 4;
      // DPDP s.5(3): English or an Eighth Schedule language).
      ...adoptGuestLocale(event, notice.storefront.languages),
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const missing = err instanceof ApiError && (err.status === 404 || err.status === 403);
    if (missing) event.locals.storeNotFound = true;
    return {
      notice: null,
      state: missing ? ('not-found' as const) : ('unreachable' as const),
      ...adoptGuestLocale(event, null),
    };
  }
};
