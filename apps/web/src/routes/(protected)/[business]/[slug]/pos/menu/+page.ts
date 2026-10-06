import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** Legacy `/pos/menu` (POS-FR-68): a 308 to the catalog's items list, query kept. */
export const load: PageLoad = ({ url }) => {
  redirect(308, `${url.pathname.replace(/\/pos\/menu\/?$/, '/menu/items')}${url.search}`);
};
