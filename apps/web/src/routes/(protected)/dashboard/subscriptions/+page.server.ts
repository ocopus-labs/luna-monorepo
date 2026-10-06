import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** PRD 18 BIL-FR-09: the old subscriptions page is billing now. */
export const load: PageServerLoad = () => {
  redirect(308, '/dashboard/billing');
};
