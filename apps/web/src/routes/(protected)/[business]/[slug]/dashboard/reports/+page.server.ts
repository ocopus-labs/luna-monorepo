import { businessRoute, can, getResourceLabel } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { PageServerLoad } from './$types';

/**
 * What the reports hub may show (analytics-brief §4, §6.3 an13–an16, D9),
 * from the capability map on the server so the manifest never reaches the
 * browser.
 *
 *  - `allowed`: the hub at all (`analytics/report`: MANAGER+ and ACCOUNTANT).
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
  return {
    reports: {
      allowed: allowed('analytics/report'),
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
