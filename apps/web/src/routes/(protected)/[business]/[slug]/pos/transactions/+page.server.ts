import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** The old app's transactions list lives at `/payments` now (finance-brief D1). */
export const load: PageServerLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/payments${url.search}`);
};
