import { couponsAccess } from '$lib/access/coupons-access';
import type { PageLoad } from './$types';

/** The coupons gate (customers-brief §3), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { coupons: null };
  return { coupons: couponsAccess(data.context, data.capabilities) };
};
