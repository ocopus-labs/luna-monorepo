import { gstAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** RX-25: Finance › GST › E-way bill, from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { gst: null };
  return { gst: gstAccess(data.context, data.capabilities) };
};
