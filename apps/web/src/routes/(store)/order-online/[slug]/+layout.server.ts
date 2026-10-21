import { fetchStoreConfig, fetchStoreHome, fetchStoreMenu } from '@ocopus/client-core';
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
 * Every business page on the guest host (consumer-pages-plan v2 §4, CX2),
 * server-rendered: the business home always (it works with online ordering
 * off, so a business page never dead-ends), and the online config and menu
 * when the business takes orders online (PRD 06 ONL-FR-01, §8). The three
 * calls go out together; with ordering off the config and menu calls are
 * refused and ignored. Open / closed comes from the server (ONL-FR-09); no
 * session is read here.
 */
export const load: LayoutServerLoad = async (event) => {
  const client = serverStoreClient(event);
  const slug = event.params.slug;
  const [home, config, menu] = await Promise.allSettled([
    fetchStoreHome(client, slug),
    fetchStoreConfig(client, slug),
    fetchStoreMenu(client, slug),
  ]);

  if (home.status === 'rejected') {
    redirectOnMaintenance(home.reason, event);
    const state = classifyStoreError(home.reason);
    // An unknown slug is a 404 page, not a 200 (hooks.server.ts).
    if (state === 'not-found') event.locals.storeNotFound = true;
    return {
      state,
      home: null,
      config: null,
      menu: null,
      ordering: 'off' as const,
      ...adoptGuestLocale(event, null),
    };
  }

  const h = home.value;
  // Ordering is on per the home; the store needs both its config and menu.
  // A failure there (not "switched off") is "can't reach us" for the
  // ordering pages only: the home and the menu still render.
  let ordering: 'on' | 'off' | 'unreachable' = 'off';
  if (h.ordering.enabled) {
    if (config.status === 'fulfilled' && menu.status === 'fulfilled') ordering = 'on';
    else {
      const failed = config.status === 'rejected' ? config.reason : (menu as PromiseRejectedResult).reason;
      redirectOnMaintenance(failed, event);
      ordering = classifyStoreError(failed) === 'disabled' ? 'off' : 'unreachable';
    }
  }

  return {
    state: 'ok' as const,
    home: h,
    config: ordering === 'on' && config.status === 'fulfilled' ? config.value : null,
    menu: ordering === 'on' && menu.status === 'fulfilled' ? menu.value : null,
    ordering,
    // The guest page theme on <html> (GC2), and the announcement this
    // device dismissed, so a dismissed one is never rendered.
    ...adoptStorefrontTheme(event.locals, h.storefront.theme),
    // The guest's language among the ones this business offers (i18n PR 4).
    ...adoptGuestLocale(event, h.storefront.languages),
    dismissedAnnouncement:
      event.cookies.get(announcementCookieName(h.business.slug || slug)) ?? null,
  };
};
