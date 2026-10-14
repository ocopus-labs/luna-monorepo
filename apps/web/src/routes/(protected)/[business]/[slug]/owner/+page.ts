import { uiCapabilities } from '@ocopus/domain/browser';
import { ordersAccess } from '$lib/access/orders-access';
import { canUseOwnerHome } from '$lib/device/mode';
import { tenantBase } from '$lib/tenant/paths';
import type { PageLoad } from './$types';

/**
 * Owner home's gate (NAT-08, native-apps-brief §2.2): owners and managers
 * only (STAFF and ACCOUNTANT never see this mode). What each section may
 * load comes from the caller's evaluated capability set, and the API
 * enforces the same: `owner-home/today` (the money) 403s anyone but owners
 * and managers with `analytics:view`, so a STAFF network log never holds a
 * figure.
 */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { owner: null };
  const { business, role } = data.context;
  const { allowed } = uiCapabilities(data.capabilities);
  const ids = new Set(
    data.nav.groups.flatMap((g) =>
      g.items.filter((i) => i.visibility === 'shown').map((i) => i.id),
    ),
  );
  const owner = canUseOwnerHome(role);
  return {
    owner: {
      allowed: owner,
      businessId: business.id,
      businessName: business.name,
      tenant: tenantBase(business.type, business.slug),
      today: owner && allowed('owner.today'),
      approvals: owner && allowed('owner.approvals'),
      decide: owner && allowed('owner.approvals.decide'),
      alerts: owner && allowed('owner.alerts'),
      dashboard: ids.has('dashboard'),
      reports: ids.has('reports'),
      ordersWaiting: ordersAccess(data.context, data.capabilities).approve,
    },
  };
};
