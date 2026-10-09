import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** The old app's path (inventory-brief §2.1): Stock is `/inventory` now. */
export const load: PageServerLoad = ({ url }) => {
  redirect(308, `${url.pathname.replace(/\/stock\/?$/, '')}${url.search}`);
};
