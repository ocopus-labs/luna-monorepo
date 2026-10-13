import { couponsAccess } from '$lib/server/coupons-access';
import type { PageServerLoad } from './$types';

/** The coupons gate (customers-brief §3), from the capability map on the server. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { coupons: null };
  return { coupons: couponsAccess(data.context, data.capabilities) };
};
