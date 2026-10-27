import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** RX-45: the period lock became Close period (month close with a hard lock). */
export const load: PageLoad = ({ url }) => {
  redirect(308, url.pathname.replace(/\/period-lock$/, '/close') + url.search);
};
