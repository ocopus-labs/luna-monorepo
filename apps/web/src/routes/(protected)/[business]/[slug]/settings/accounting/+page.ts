import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The old app's accounting exports live on the Exports page now (finance-brief D1, D16). */
export const load: PageLoad = ({ params }) => {
  redirect(308, `/${params.business}/${params.slug}/exports`);
};
