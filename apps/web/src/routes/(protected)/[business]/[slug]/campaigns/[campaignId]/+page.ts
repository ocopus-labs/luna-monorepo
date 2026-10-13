import { campaignsAccess } from '$lib/access/campaigns-access';
import type { PageLoad } from './$types';

/** The campaigns gate (customers-brief §3), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { campaigns: null };
  return { campaigns: campaignsAccess(data.context, data.capabilities) };
};
