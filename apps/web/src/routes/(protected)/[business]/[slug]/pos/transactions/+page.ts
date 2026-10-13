import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The old app's transactions list lives at `/payments` now (finance-brief D1). */
export const load: PageLoad = ({ params, url }) => {
  redirect(308, `/${params.business}/${params.slug}/payments${url.search}`);
};
