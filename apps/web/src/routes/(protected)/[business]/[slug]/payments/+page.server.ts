import { paymentsAccess } from '$lib/server/finance-access';
import type { PageServerLoad } from './$types';

/** Payments' gate (finance-brief §3, D12), from the capability map on the server. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { payments: null };
  return { payments: paymentsAccess(data.capabilities) };
};
