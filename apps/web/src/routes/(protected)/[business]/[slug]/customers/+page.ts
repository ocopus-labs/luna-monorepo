import { customersAccess } from '$lib/access/customers-access';
import type { PageLoad } from './$types';

/** The customers gate (customers-brief §3), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { customers: null };
  return { customers: customersAccess(data.capabilities) };
};
