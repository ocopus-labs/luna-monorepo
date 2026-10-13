import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** Usage is per business now, on each business's billing page; pa21 lists them all. */
export const load: PageLoad = () => {
  redirect(308, '/dashboard/billing');
};
