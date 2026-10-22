import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** `/delivery` opens the dispatch board (delivery-brief §2). */
export const load: PageLoad = ({ url }) => {
  redirect(307, `${url.pathname.replace(/\/+$/, '')}/active${url.search}`);
};
