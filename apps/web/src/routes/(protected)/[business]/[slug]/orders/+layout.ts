import { error } from '@sveltejs/kit';
import { fetchPosSettings, tendersFromSettings } from '@ocopus/client-core';
import { loadApi } from '$lib/load/api';
import { ordersAccess } from '$lib/access/orders-access';
import type { LayoutLoad } from './$types';

/**
 * The Orders area's capability gate (PRD 04 §2), read from the caller's
 * capability set. Deferred or unbacked → 404 (PRD 00 §4.3); a
 * role, feature or grace reason renders its own state in the layout. The
 * tenders for "Take payment" come from `settings.paymentMethods`, as on the
 * till (ORD-FR-22, POS-FR-35); if that read fails, cash, card and UPI.
 */
export const load: LayoutLoad = async (event) => {
  const data = await event.parent();
  if (data.outcome !== 'ok') return { orders: null, tenders: [] };
  const access = ordersAccess(data.context, data.capabilities);
  if (!access.read && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  const settings = access.pay
    ? await fetchPosSettings(loadApi(event).staff, data.context.business.id).catch(() => null)
    : null;
  return {
    orders: access,
    tenders: access.pay ? tendersFromSettings(settings?.paymentMethods ?? null) : [],
  };
};
