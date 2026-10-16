import { paymentsAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** Payments › UPI to verify (OFF-06): its gate, from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { payments: null };
  return { payments: paymentsAccess(data.capabilities) };
};
