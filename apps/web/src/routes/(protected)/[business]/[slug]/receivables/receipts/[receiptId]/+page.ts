import { receivablesAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** RX-31b: one customer receipt; the receivables gate from the capability set. */
export const load: PageLoad = async ({ parent, params }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { receivables: null, receiptId: params.receiptId };
  return { receivables: receivablesAccess(data.capabilities), receiptId: params.receiptId };
};
