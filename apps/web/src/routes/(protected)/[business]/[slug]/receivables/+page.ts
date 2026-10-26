import { receivablesAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** RX-31: the receivables gate (`receivables.*`), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { receivables: null };
  return { receivables: receivablesAccess(data.capabilities) };
};
