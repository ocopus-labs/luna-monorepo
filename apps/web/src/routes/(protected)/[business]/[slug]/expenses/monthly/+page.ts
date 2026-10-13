import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The old app's /expenses/monthly lives at /expenses/month now (finance-brief D1). */
export const load: PageLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/expenses/month${url.search}`);
};
