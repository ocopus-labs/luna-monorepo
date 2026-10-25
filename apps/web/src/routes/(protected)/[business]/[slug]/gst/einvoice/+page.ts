import { gstAccess } from '$lib/access/finance-access';
import type { PageLoad } from './$types';

/** RX-24: Finance › GST › E-invoice, from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { gst: null };
  return { gst: gstAccess(data.context, data.capabilities) };
};
