import { error } from '@sveltejs/kit';
import { ordersAccess } from '$lib/server/orders-access';
import type { LayoutServerLoad } from './$types';

/**
 * The Orders area's capability gate (PRD 04 §2), resolved on the server from
 * the generated capability map. Deferred or unbacked → 404 (PRD 00 §4.3); a
 * role, feature or grace reason renders its own state in the layout.
 */
export const load: LayoutServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { orders: null };
  const access = ordersAccess(data.context);
  if (!access.read && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  return { orders: access };
};
