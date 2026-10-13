import { gstAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** The GST gate (finance-brief §3, §5.4), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { gst: null };
  return { gst: gstAccess(data.context, data.capabilities) };
};
