import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** PRD 18 BIL-FR-09: the old subscriptions page is billing now. */
export const load: PageLoad = () => {
  redirect(308, '/dashboard/billing');
};
