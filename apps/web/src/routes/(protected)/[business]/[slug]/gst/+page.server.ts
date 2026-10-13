import { gstAccess } from '$lib/server/finance-access';
import type { PageServerLoad } from './$types';

/** The GST gate (finance-brief §3, §5.4), from the capability map on the server. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { gst: null };
  return { gst: gstAccess(data.context, data.capabilities) };
};
