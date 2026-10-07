import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The waitlist lives in the Tables workspace (PRD 05 §3): `/waitlist` → `/tables/waitlist`. */
export const load: PageLoad = ({ url }) => {
  redirect(308, `${url.pathname.replace(/\/waitlist\/?$/, '/tables/waitlist')}${url.search}`);
};
