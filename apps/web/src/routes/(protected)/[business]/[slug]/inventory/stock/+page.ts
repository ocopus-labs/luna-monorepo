import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The old app's path (inventory-brief §2.1): Stock is `/inventory` now. */
export const load: PageLoad = ({ url }) => {
  redirect(308, `${url.pathname.replace(/\/stock\/?$/, '')}${url.search}`);
};
