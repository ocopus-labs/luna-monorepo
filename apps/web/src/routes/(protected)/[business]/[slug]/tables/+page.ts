import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** `/tables` opens the floor (PRD 05 §3). */
export const load: PageLoad = ({ url }) => {
  redirect(307, `${url.pathname.replace(/\/+$/, '')}/layout${url.search}`);
};
