import { paymentsAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** Payments' gate (finance-brief §3, D12), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { payments: null };
  return { payments: paymentsAccess(data.capabilities) };
};
