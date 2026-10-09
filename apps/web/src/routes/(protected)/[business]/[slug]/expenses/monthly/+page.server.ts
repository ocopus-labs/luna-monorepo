import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** The old app's /expenses/monthly lives at /expenses/month now (finance-brief D1). */
export const load: PageServerLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/expenses/month${url.search}`);
};
