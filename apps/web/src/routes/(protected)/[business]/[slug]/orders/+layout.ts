import { error } from '@sveltejs/kit';
import { ordersAccess } from '$lib/access/orders-access';
import type { LayoutLoad } from './$types';

/**
 * The Orders area's capability gate (PRD 04 §2), read from the caller's
 * capability set. Deferred or unbacked → 404 (PRD 00 §4.3); a
 * role, feature or grace reason renders its own state in the layout. The
 * tenders for "Take payment" (`settings.paymentMethods`, ORD-FR-22) are a
 * query on the order page (`$lib/pos/tenders-query`), so this load waits for
 * nothing (perf PR 5).
 */
export const load: LayoutLoad = async (event) => {
  const data = await event.parent();
  if (data.outcome !== 'ok') return { orders: null };
  const access = ordersAccess(data.context, data.capabilities);
  if (!access.read && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  return { orders: access };
};
