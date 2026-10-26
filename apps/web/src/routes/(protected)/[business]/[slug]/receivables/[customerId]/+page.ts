import { receivablesAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** RX-31: one customer's account; the receivables gate from the capability set. */
export const load: PageLoad = async ({ parent, params }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { receivables: null, customerId: params.customerId };
  return { receivables: receivablesAccess(data.capabilities), customerId: params.customerId };
};
