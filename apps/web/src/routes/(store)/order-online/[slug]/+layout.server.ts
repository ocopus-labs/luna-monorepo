import { fetchStoreConfig, fetchStoreMenu } from '@ocopus/client-core';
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
 * The storefront's config and menu, server-rendered (PRD 06 ONL-FR-01, §8).
 * Open / closed comes from the server (ONL-FR-09); the page never evaluates
 * business hours. No session is read here.
 */
export const load: LayoutServerLoad = async (event) => {
  const client = serverStoreClient(event);
  try {
    const [config, menu] = await Promise.all([
      fetchStoreConfig(client, event.params.slug),
      fetchStoreMenu(client, event.params.slug),
    ]);
    return {
      state: 'ok' as const,
      config,
      menu,
      // The guest page theme on <html> (GC2), and the announcement this
      // device dismissed, so a dismissed one is never rendered.
      ...adoptStorefrontTheme(event.locals, config.storefront.theme),
      // The guest's language among the ones this business offers (i18n PR 4).
      ...adoptGuestLocale(event, config.storefront.languages),
      dismissedAnnouncement:
        event.cookies.get(announcementCookieName(config.business.slug || event.params.slug)) ??
        null,
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const state = classifyStoreError(err);
    // An unknown slug is a 404 page, not a 200 (hooks.server.ts).
    if (state === 'not-found') event.locals.storeNotFound = true;
    return {
      state,
      config: null,
      menu: null,
      ...adoptGuestLocale(event, null),
    };
  }
};
