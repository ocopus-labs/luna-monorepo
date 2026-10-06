import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * PRD 18 BIL-FR-09: an old Dodo return path. It has no page of its own; it
 * hands over to the result page with the query (`status`, `subscription_id`)
 * intact.
 */
export const GET: RequestHandler = ({ url }) => {
  const query = new URLSearchParams(url.search);
  if (!query.has('from')) query.set('from', 'checkout');
  redirect(307, `/dashboard/subscriptions/result?${query.toString()}`);
};
