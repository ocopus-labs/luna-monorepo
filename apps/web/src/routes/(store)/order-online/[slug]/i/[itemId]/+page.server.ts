import { fetchStoreItem } from '@ocopus/client-core';
import { classifyStoreError, redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/**
 * `/<slug>/i/<id>` (CX2, plan §4.5): one dish, server-rendered so a shared
 * link previews with its photo. Read alongside the layout's calls (no
 * `parent()`), whether or not the business takes orders online. A dish
 * that isn't on the menu is a real 404 with a way back to the menu.
 */
export const load: PageServerLoad = async (event) => {
  try {
    return {
      dish: await fetchStoreItem(serverStoreClient(event), event.params.slug, event.params.itemId),
      dishState: 'ok' as const,
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const state = classifyStoreError(err);
    if (state === 'not-found') event.locals.storeNotFound = true;
    return { dish: null, dishState: state };
  }
};
