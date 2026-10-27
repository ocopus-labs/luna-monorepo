import { storedValueAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** RX-48: the gift vouchers and store credit gate (`storedValue.*`), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { storedValue: null };
  return { storedValue: storedValueAccess(data.capabilities) };
};
