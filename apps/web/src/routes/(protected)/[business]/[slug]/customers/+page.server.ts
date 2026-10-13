import { customersAccess } from '$lib/server/customers-access';
import type { PageServerLoad } from './$types';

/** The customers gate (customers-brief §3), from the capability map on the server. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { customers: null };
  return { customers: customersAccess(data.capabilities) };
};
