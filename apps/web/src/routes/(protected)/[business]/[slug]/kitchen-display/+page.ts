import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** Old links and bookmarks: the queue is the default screen (the nav points at it directly). */
export const load: PageLoad = ({ url }) => {
  redirect(307, `${url.pathname.replace(/\/+$/, '')}/orders${url.search}`);
};
