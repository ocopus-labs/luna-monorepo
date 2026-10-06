import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Usage is a section of the billing page (BIL-FR-13). */
export const load: PageServerLoad = () => {
  redirect(308, '/dashboard/billing#usage');
};
