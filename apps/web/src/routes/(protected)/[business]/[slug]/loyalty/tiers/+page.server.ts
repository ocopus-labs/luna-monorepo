import { loyaltyAccess } from '$lib/server/loyalty-access';
import type { PageServerLoad } from './$types';

/** Loyalty's gate (customers-brief §3), from the capability map on the server. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { loyalty: null };
  return { loyalty: loyaltyAccess(data.context, data.capabilities) };
};
