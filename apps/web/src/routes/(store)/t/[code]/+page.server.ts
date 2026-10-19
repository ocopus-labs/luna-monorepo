import { ApiError, resolveShortLink, shortLinkMenuPath } from '@ocopus/client-core';
import { redirect } from '@sveltejs/kit';
import { hostConfig } from '$lib/host-config';
import { guestAwarePath } from '$lib/hosts';
import { redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import { adoptGuestLocale } from '$lib/server/guest-locale';
import type { PageServerLoad } from './$types';

/**
 * A printed table code, `/t/<code>` (PR D1, domains-plan §3.2): resolved on
 * the server (the API throttles per guest address, which this server
 * forwards) and sent on with a 302 to the table's menu with its current QR
 * token, so ordering and anti-abuse work exactly as with a long link. On the
 * guest host the menu has its short path. Never cached: rotating the token
 * changes where the same code goes.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  let target: string;
  try {
    const resolved = await resolveShortLink(serverStoreClient(event), event.params.code);
    target = guestAwarePath(shortLinkMenuPath(resolved), event.url, hostConfig());
  } catch (err) {
    redirectOnMaintenance(err, event);
    if (err instanceof ApiError && err.status === 404) {
      event.setHeaders({ 'x-robots-tag': 'noindex' });
      return { state: 'not-found' as const, ...adoptGuestLocale(event, null) };
    }
    if (err instanceof ApiError && err.status === 429) {
      return { state: 'busy' as const, ...adoptGuestLocale(event, null) };
    }
    return { state: 'unreachable' as const, ...adoptGuestLocale(event, null) };
  }
  redirect(302, target);
};
