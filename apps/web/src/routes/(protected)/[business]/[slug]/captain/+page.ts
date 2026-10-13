import { posAccess } from '$lib/access/pos-access';
import { ordersAccess } from '$lib/access/orders-access';
import { modeAvailability } from '$lib/device/mode';
import { tenantBase } from '$lib/tenant/paths';
import type { PageLoad } from './$types';

/**
 * The Captain floor's gate (NAT-04): the till with dine-in (the floor and
 * table sessions) from the caller's capability set, so a role without it
 * gets a state, not a broken page. Accepting QR orders is its own
 * capability (`orders.approve`, decided per order). Nothing else is loaded
 * here: the page reads the tables and the queue itself, live.
 */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { captain: null };
  const { business, role } = data.context;
  const pos = posAccess(data.context, data.capabilities);
  const orders = ordersAccess(data.context, data.capabilities);
  return {
    captain: {
      allowed: modeAvailability(role, data.capabilities).captain,
      reason: pos.sell ? null : pos.reason,
      canEnableFeature: pos.canEnableFeature,
      addRounds: pos.addRounds,
      approve: orders.read && orders.approve,
      ordersRead: orders.read,
      role,
      businessId: business.id,
      businessName: business.name,
      currency: business.currency,
      timezone: business.timezone,
      tenant: tenantBase(business.type, business.slug),
    },
  };
};
