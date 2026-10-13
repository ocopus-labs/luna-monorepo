import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The old app's /expenses/reports lives at /expenses/range now (finance-brief D1). */
export const load: PageLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/expenses/range${url.search}`);
};
