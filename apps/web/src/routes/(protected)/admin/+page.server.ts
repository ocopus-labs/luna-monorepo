import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Phase A has one admin screen: subscriptions by business (pa06). */
export const load: PageServerLoad = () => {
  redirect(307, '/admin/subscriptions');
};
