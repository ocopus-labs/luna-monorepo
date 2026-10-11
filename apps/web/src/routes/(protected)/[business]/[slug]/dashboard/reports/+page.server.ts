import { OWNER_ROLES, businessRoute, can, getResourceLabel, type UserRole } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { PageServerLoad } from './$types';

/**
 * What the reports hub may show (analytics-brief §4, §6.3 an13–an16, D9),
 * from the capability map on the server so the manifest never reaches the
 * browser.
 *
 *  - `allowed`: the hub at all (`analytics/report`: MANAGER+ and ACCOUNTANT),
 *    also when only the plan denies it (`planLocked`: the figures are full
 *    analytics, GROWTH); `figures` says whether the report may be fetched.
 *  - `full`: every section (MANAGER and above, who can open analytics);
 *    otherwise the accountant hub: the summary, GST and Exports, nothing
 *    else, and no request for the rest (the API returns the summary only).
 *  - each quick export, saved reports and the builder on their own route and
 *    feature, so a narrower role or a turned-off feature drops just that row.
 */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { reports: null };
  const ctx = capabilityContext(data.context);
  const allowed = (path: string, method: 'GET' | 'POST' | 'DELETE' = 'GET', features?: string[]) =>
    can(ctx, { route: businessRoute(path, method), ...(features ? { features } : {}) }).allowed;
  const type = data.context.business.type;
  // The figures are full analytics (GROWTH, plans v2). A plan denial keeps
  // the hub open for the role, with GST and the exports that aren't
  // plan-gated, and a "Full analytics is on Growth" notice for the figures.
  const report = can(ctx, { route: businessRoute('analytics/report') });
  const planLocked = !report.allowed && report.reason === 'plan';
  return {
    reports: {
      allowed: report.allowed || planLocked,
      figures: report.allowed,
      planLocked,
      owner: OWNER_ROLES.includes(data.context.role as UserRole),
      full: allowed('analytics/sales'),
      exportCsv: allowed('analytics/report/export'),
      builder: allowed('analytics/reports/query', 'POST'),
      saved: allowed('analytics/reports/saved'),
      deleteSaved: allowed('analytics/reports/saved/:reportId', 'DELETE'),
      assistant: allowed('agent/sessions', 'GET', ['ai-assistant']),
      gst: allowed('tax/gst-summary'),
      exportsPage: allowed('accounting/exports'),
      accountingHistory: allowed('accounting/exports'),
      quick: {
        sales: allowed('orders/export'),
        payments: allowed('payments/export'),
        expenses: allowed('expenses/export', 'GET', ['expenses']),
        inventory: allowed('inventory/export', 'GET', ['inventory']),
        team: allowed('team/export', 'GET', ['team']),
        customers: allowed('customers/export', 'GET', ['customers']),
      },
      labels: {
        orders: getResourceLabel(type, 'operations'),
        catalog: getResourceLabel(type, 'catalog'),
      },
    },
  };
};
