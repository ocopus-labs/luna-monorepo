import { fetchStoreConfig, fetchStoreMenu } from '@ocopus/client-core';
import {
  adoptPalette,
  classifyStoreError,
  redirectOnMaintenance,
  serverStoreClient,
} from '$lib/server/store';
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
      palette: adoptPalette(event.locals, config.business.palette),
    };
  } catch (err) {
    redirectOnMaintenance(err, event);
    return { state: classifyStoreError(err), config: null, menu: null };
  }
};
