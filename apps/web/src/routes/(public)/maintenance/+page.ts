import { fetchMaintenance } from '@ocopus/client-core';
import { loadApi } from '$lib/load/api';
import type { PageLoad } from './$types';

/**
 * `/maintenance` first paint (public-display-tracking-brief §6.1): the
 * platform's message and expected end from the public status endpoint,
 * without cookies (a public route never reads a session). `no-store`, so a
 * cached page never says "we're back" or "down" from an old answer.
 *
 * Universal (TAURI-02): the staff layouts send people here, so the SPA build
 * keeps this page; on the web it still renders on the server first.
 */
export const load: PageLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  const status = await fetchMaintenance(loadApi(event).public).catch(() => null);
  return {
    maintenance: status
      ? {
          on: status.on,
          message: status.message ?? null,
          until: status.until ?? null,
        }
      : null,
    checkedAt: status ? Date.now() : null,
  };
};
