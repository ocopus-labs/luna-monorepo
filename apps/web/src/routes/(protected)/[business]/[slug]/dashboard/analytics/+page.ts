import {
  OWNER_ROLES,
  getResourceLabel,
  uiCapabilities,
  type UserRole,
} from '@ocopus/domain/browser';
import type { PageLoad } from './$types';

/**
 * What the analytics page may show (analytics-brief §4, §6.2), read from the
 * caller's evaluated capability set (`analytics.*`), so the manifest never
 * reaches a client.
 *
 *  - `allowed`: the page itself (`analytics/sales`, SA/FO/OWN/MGR). STAFF and
 *    ACCOUNTANT get the forbidden state and no request is made (§4).
 *  - each section's endpoint is checked on its own, so a narrower role or a
 *    turned-off feature drops only that section;
 *  - each drill-in only when the caller can open the page behind it
 *    (Net sales → Reports with the same range, ANL-FR-47; Export is the
 *    report CSV from the server, §11).
 */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { analytics: null };
  const caps = uiCapabilities(data.capabilities);
  const allowed = caps.allowed;
  const type = data.context.business.type;
  // Trends, breakdowns, the heatmap, staff and reports are full analytics
  // (GROWTH, plans v2): on a lower plan the page says so once, calmly.
  const trend = caps.result('analytics.trend');
  return {
    analytics: {
      allowed: allowed('analytics.sales'),
      planLocked: !trend.allowed && trend.reason === 'plan',
      owner: OWNER_ROLES.includes(data.context.role as UserRole),
      sections: {
        trend: trend.allowed,
        breakdown: allowed('analytics.breakdown'),
        heatmap: allowed('analytics.heatmap'),
        // UI-4h: channel → payment flow, read through the report builder's
        // query (same roles and plan as the trend).
        flow: allowed('analytics.query'),
      },
      links: {
        orders: allowed('analytics.orders'),
        payments: allowed('analytics.payments'),
        expenses: allowed('analytics.expenses'),
        variance: allowed('analytics.variance'),
        wastage: allowed('analytics.wastage'),
        team: allowed('analytics.team'),
        reports: allowed('analytics.report'),
        reportExport: allowed('analytics.report.export'),
      },
      labels: {
        orders: getResourceLabel(type, 'operations'),
      },
    },
  };
};
