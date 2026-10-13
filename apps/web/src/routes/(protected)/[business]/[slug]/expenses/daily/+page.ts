import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The old app's /expenses/daily lives at /expenses now (finance-brief D1). */
export const load: PageLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/expenses${url.search}`);
};
