import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The nav points at `/kitchen-display`; the queue is the default screen. */
export const load: PageLoad = ({ url }) => {
  redirect(307, `${url.pathname.replace(/\/+$/, '')}/orders${url.search}`);
};
