import { fetchTableInfo, fetchTableMenu } from '@ocopus/client-core';
import {
  adoptPalette,
  classifyStoreError,
  redirectOnMaintenance,
  serverStoreClient,
} from '$lib/server/store';
import type { LayoutServerLoad } from './$types';

/**
 * The QR table page's business info, table check and menu, server-rendered
 * (PRD 06 ONL-FR-41, -42). Loaded by slug, never from session storage, so a
 * direct open works. The table token is the QR URL's `t`.
 */
export const load: LayoutServerLoad = async (event) => {
  const client = serverStoreClient(event);
  const tableToken = event.url.searchParams.get('t');
  try {
    const [info, menu] = await Promise.all([
      fetchTableInfo(client, event.params.slug, {
        tableNumber: event.params.table,
        ...(tableToken && { token: tableToken }),
      }),
      fetchTableMenu(client, event.params.slug),
    ]);
    return {
      state: 'ok' as const,
      info,
      menu,
      tableToken,
      palette: adoptPalette(event.locals, info.business.palette),
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    return { state: classifyStoreError(err), info: null, menu: null, tableToken };
  }
};
