import { exportsAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** The exports gate (finance-brief §3, §5.5, D3), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { exports: null };
  return { exports: exportsAccess(data.context, data.capabilities) };
};
