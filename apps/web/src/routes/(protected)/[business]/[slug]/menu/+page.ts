import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** `/menu` opens the item list (PRD 08 §3). */
export const load: PageLoad = ({ url }) => {
  redirect(307, `${url.pathname.replace(/\/+$/, '')}/items${url.search}`);
};
