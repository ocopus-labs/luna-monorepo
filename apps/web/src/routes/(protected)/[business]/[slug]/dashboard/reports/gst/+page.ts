import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The old app's GST report lives at /gst now (finance-brief D1). */
export const load: PageLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/gst${url.search}`);
};
