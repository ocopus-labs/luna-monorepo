import { exportsAccess } from '$lib/server/finance-access';
import type { PageServerLoad } from './$types';

/** The exports gate (finance-brief §3, §5.5, D3), from the capability map on the server. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { exports: null };
  return { exports: exportsAccess(data.context, data.capabilities) };
};
