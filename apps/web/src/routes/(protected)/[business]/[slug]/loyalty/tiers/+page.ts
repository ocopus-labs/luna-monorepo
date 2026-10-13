import { loyaltyAccess } from '$lib/access/loyalty-access';
import type { PageLoad } from './$types';

/** Loyalty's gate (customers-brief §3), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { loyalty: null };
  return { loyalty: loyaltyAccess(data.context, data.capabilities) };
};
