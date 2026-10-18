import { ApiError, fetchGuestPrivacy } from '@ocopus/client-core';
import { adoptStorefrontTheme, redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/**
 * The guest notice Luna hosts for one restaurant (compliance PR-5), linked
 * from the one-line notice under every guest contact field. Public, no
 * session; cacheable for a few minutes (it only changes when the owner edits
 * the privacy contact).
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'public, max-age=300' });
  try {
    const notice = await fetchGuestPrivacy(serverStoreClient(event), event.params.slug);
    // The restaurant's guest page theme (GC2), like its other guest pages.
    return { notice, state: 'ok' as const, ...adoptStorefrontTheme(event.locals, notice.storefront.theme) };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const missing = err instanceof ApiError && (err.status === 404 || err.status === 403);
    return { notice: null, state: missing ? ('not-found' as const) : ('unreachable' as const) };
  }
};
