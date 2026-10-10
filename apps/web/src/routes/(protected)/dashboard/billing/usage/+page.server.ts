import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Usage is per business now, on each business's billing page; pa21 lists them all. */
export const load: PageServerLoad = () => {
  redirect(308, '/dashboard/billing');
};
