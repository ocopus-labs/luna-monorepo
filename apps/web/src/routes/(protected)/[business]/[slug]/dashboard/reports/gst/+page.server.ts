import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** The old app's GST report lives at /gst now (finance-brief D1). */
export const load: PageServerLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/gst${url.search}`);
};
