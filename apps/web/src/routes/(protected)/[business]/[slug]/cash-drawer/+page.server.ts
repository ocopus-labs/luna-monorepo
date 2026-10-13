import { drawerAccess } from '$lib/server/finance-access';
import type { PageServerLoad } from './$types';

/** The cash drawer's gate (finance-brief §3, D7), from the capability map on the server. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { drawer: null };
  return { drawer: drawerAccess(data.capabilities) };
};
