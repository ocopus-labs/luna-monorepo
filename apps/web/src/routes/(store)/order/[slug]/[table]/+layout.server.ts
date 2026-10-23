import { fetchGuestCalls, fetchTableInfo, fetchTableMenu } from '@ocopus/client-core';
import {
  adoptStorefrontTheme,
  classifyStoreError,
  redirectOnMaintenance,
  serverStoreClient,
} from '$lib/server/store';
import { adoptGuestLocale } from '$lib/server/guest-locale';
import { announcementCookieName } from '$lib/store/announcement';
import type { LayoutServerLoad } from './$types';

/**
 * The QR table page's business info, table check and menu, server-rendered
 * (PRD 06 ONL-FR-41, -42). Loaded by slug, never from session storage, so a
 * direct open works. The table token is the QR URL's `t`.
 */
export const load: LayoutServerLoad = async (event) => {
  const client = serverStoreClient(event);
  // Per-device content (this phone's calls and its bill): never shared caches.
  event.setHeaders({ 'cache-control': 'private, no-store' });
  const tableToken = event.url.searchParams.get('t');
  try {
    const [info, menu, calls] = await Promise.all([
      fetchTableInfo(client, event.params.slug, {
        tableNumber: event.params.table,
        ...(tableToken && { token: tableToken }),
      }),
      fetchTableMenu(client, event.params.slug),
      // Call staff (restroiq-gaps-brief §2): whether the business takes calls
      // here and what this table already asked for. Optional for the page:
      // null means "ask again in the browser", never "no calls".
      fetchGuestCalls(client, event.params.slug, {
        table: event.params.table,
        t: tableToken,
      }).catch(() => null),
    ]);
    // QA-8 P3-5: a table the link doesn't match answers 404 too (its page
    // says "We can't find this table" first; `hooks.server.ts`).
    if (info.table && !info.table.valid) event.locals.storeNotFound = true;
    return {
      state: 'ok' as const,
      info,
      menu,
      calls,
      tableToken,
      // The guest page theme on <html> (GC2), and the announcement this
      // device dismissed, so a dismissed one is never rendered.
      ...adoptStorefrontTheme(event.locals, info.storefront.theme),
      // The guest's language among the ones this business offers (i18n PR 4).
      ...adoptGuestLocale(event, info.storefront.languages),
      dismissedAnnouncement:
        event.cookies.get(announcementCookieName(info.business.slug || event.params.slug)) ?? null,
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const state = classifyStoreError(err);
    // An unknown slug is a 404 page, not a 200 (hooks.server.ts).
    if (state === 'not-found') event.locals.storeNotFound = true;
    return {
      state,
      info: null,
      menu: null,
      calls: null,
      tableToken,
      ...adoptGuestLocale(event, null),
    };
  }
};
