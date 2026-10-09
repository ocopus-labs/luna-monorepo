import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** The old app's /expenses/daily lives at /expenses now (finance-brief D1). */
export const load: PageServerLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/expenses${url.search}`);
};
