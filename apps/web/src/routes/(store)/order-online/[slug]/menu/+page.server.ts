import { fetchBrowseMenu } from '@ocopus/client-core';
import { classifyStoreError, redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/**
 * `/<slug>/menu` (CX2): the menu to browse. The ordering pages' menu is
 * already in the layout when the business takes orders online; otherwise
 * the browse menu is read here (the same projection, ordering off).
 */
export const load: PageServerLoad = async (event) => {
  const parent = await event.parent();
  if (parent.state !== 'ok' || !parent.home || parent.menu) {
    return { browse: null, browseState: 'ok' as const };
  }
  try {
    return {
      browse: await fetchBrowseMenu(serverStoreClient(event), parent.home.business.slug),
      browseState: 'ok' as const,
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    return { browse: null, browseState: classifyStoreError(err) };
  }
};
