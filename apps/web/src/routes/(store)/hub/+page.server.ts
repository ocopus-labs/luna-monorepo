import { adoptGuestLocale } from '$lib/server/guest-locale';
import type { PageServerLoad } from './$types';

/**
 * The customer hub (CX3): no business, so any launch language may be
 * followed. Everything else is the guest's own (device history, the
 * session) and loads in the browser; the server renders the frame.
 */
export const load: PageServerLoad = (event) => {
  event.setHeaders({ 'cache-control': 'private, no-store' });
  return { ...adoptGuestLocale(event, null) };
};
