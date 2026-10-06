import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The tenant root opens the business dashboard. */
export const load: PageLoad = ({ url }) => {
  redirect(307, `${url.pathname.replace(/\/+$/, '')}/dashboard${url.search}`);
};
