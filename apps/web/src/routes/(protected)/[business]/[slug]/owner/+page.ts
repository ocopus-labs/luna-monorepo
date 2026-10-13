import { ordersAccess } from '$lib/access/orders-access';
import { canUseOwnerHome } from '$lib/device/mode';
import { tenantBase } from '$lib/tenant/paths';
import type { PageLoad } from './$types';

/**
 * Owner home's gate (NAT-04 placeholder; the real screen is NAT-08): owners
 * and managers only (native-apps-brief §2.2: STAFF and ACCOUNTANT never see
 * this mode). It loads no figures at all, so nothing here can show a STAFF
 * member a money total; the links lead to screens that enforce their own
 * rules on the server.
 */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { owner: null };
  const { business, role } = data.context;
  const ids = new Set(
    data.nav.groups.flatMap((g) =>
      g.items.filter((i) => i.visibility === 'shown').map((i) => i.id),
    ),
  );
  return {
    owner: {
      allowed: canUseOwnerHome(role),
      businessId: business.id,
      businessName: business.name,
      tenant: tenantBase(business.type, business.slug),
      dashboard: ids.has('dashboard'),
      reports: ids.has('reports'),
      approvals: ordersAccess(data.context, data.capabilities).approve,
    },
  };
};
