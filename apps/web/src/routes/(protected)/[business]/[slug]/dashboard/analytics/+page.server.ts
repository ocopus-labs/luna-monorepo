import { OWNER_ROLES, businessRoute, can, getResourceLabel, type UserRole } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { PageServerLoad } from './$types';

/**
 * What the analytics page may show (analytics-brief §4, §6.2), from the
 * capability map on the server so the manifest never reaches the browser.
 *
 *  - `allowed`: the page itself (`analytics/sales`, SA/FO/OWN/MGR). STAFF and
 *    ACCOUNTANT get the forbidden state and no request is made (§4).
 *  - each section's endpoint is checked on its own, so a narrower role or a
 *    turned-off feature drops only that section;
 *  - each drill-in only when the caller can open the page behind it
 *    (Net sales → Reports with the same range, ANL-FR-47; Export is the
 *    report CSV from the server, §11).
 */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { analytics: null };
  const ctx = capabilityContext(data.context);
  const allowed = (path: string, features?: string[]) =>
    can(ctx, { route: businessRoute(path), ...(features ? { features } : {}) }).allowed;
  const type = data.context.business.type;
  // Trends, breakdowns, the heatmap, staff and reports are full analytics
  // (GROWTH, plans v2): on a lower plan the page says so once, calmly.
  const trend = can(ctx, { route: businessRoute('analytics/trend') });
  return {
    analytics: {
      allowed: allowed('analytics/sales'),
      planLocked: !trend.allowed && trend.reason === 'plan',
      owner: OWNER_ROLES.includes(data.context.role as UserRole),
      sections: {
        trend: allowed('analytics/trend'),
        breakdown: allowed('analytics/breakdown'),
        heatmap: allowed('analytics/heatmap'),
      },
      links: {
        orders: allowed('orders', ['orders']),
        payments: allowed('payments/summary'),
        expenses: allowed('expenses/summary', ['expenses']),
        variance: allowed('inventory/variance', ['inventory']),
        wastage: allowed('inventory/wastage', ['inventory']),
        team: allowed('team', ['team']),
        reports: allowed('analytics/report'),
        reportExport: allowed('analytics/report/export'),
      },
      labels: {
        orders: getResourceLabel(type, 'operations'),
      },
    },
  };
};
