import { campaignsAccess } from '$lib/server/campaigns-access';
import type { PageServerLoad } from './$types';

/** The campaigns gate (customers-brief §3), from the capability map on the server. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { campaigns: null };
  return { campaigns: campaignsAccess(data.context, data.capabilities) };
};
