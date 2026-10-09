import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** The old app's /expenses/reports lives at /expenses/range now (finance-brief D1). */
export const load: PageServerLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/expenses/range${url.search}`);
};
