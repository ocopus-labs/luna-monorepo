import { drawerAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** The cash drawer's gate (finance-brief §3, D7), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { drawer: null };
  return { drawer: drawerAccess(data.capabilities) };
};
