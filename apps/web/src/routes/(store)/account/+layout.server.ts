import { adoptGuestLocale } from '$lib/server/guest-locale';
import type { LayoutServerLoad } from './$types';

/**
 * The global account (CX3): the guest's own data, read in the browser with
 * the customer session; the server renders the frame in the guest's
 * language (no business to limit it). Never cached.
 */
export const load: LayoutServerLoad = (event) => {
  event.setHeaders({ 'cache-control': 'private, no-store' });
  return { ...adoptGuestLocale(event, null) };
};
