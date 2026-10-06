import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Invoices live in the provider's portal, linked from the billing page (BIL-FR-14). */
export const load: PageServerLoad = () => {
  redirect(308, '/dashboard/billing#invoices');
};
