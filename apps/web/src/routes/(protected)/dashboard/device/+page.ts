import { fetchBusinesses } from '@ocopus/client-core';
import { loadApi } from '$lib/load/api';
import { IS_SPA } from '$lib/platform';
import type { PageLoad } from './$types';

/**
 * Account › This device (NAT-04): what this install of the app is and what
 * it opens as. The person's roles decide whether Owner home is offered.
 */
export const load: PageLoad = async (event) => {
  if (!IS_SPA) return { roles: [] as string[], app: false };
  const businesses = await fetchBusinesses(loadApi(event).staff).catch(() => null);
  return { roles: (businesses ?? []).map((b) => b.role ?? '').filter(Boolean), app: true };
};
