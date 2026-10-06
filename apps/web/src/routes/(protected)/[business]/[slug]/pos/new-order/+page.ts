import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The old till URL (feature registry `/pos/new-order`): the till is `/pos`, query kept. */
export const load: PageLoad = ({ url }) => {
  redirect(308, `${url.pathname.replace(/\/new-order\/?$/, '')}${url.search}`);
};
