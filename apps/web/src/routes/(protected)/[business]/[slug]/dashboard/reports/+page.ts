import {
  OWNER_ROLES,
  getResourceLabel,
  verticalOf,
  uiCapabilities,
  type UserRole,
} from '@ocopus/domain/browser';
import type { PageLoad } from './$types';

/**
 * What the reports hub may show (analytics-brief §4, §6.3 an13–an16, D9),
 * read from the caller's evaluated capability set (`analytics.*`), so the
 * manifest never reaches a client.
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
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { reports: null };
  const caps = uiCapabilities(data.capabilities);
  const allowed = caps.allowed;
  const type = data.context.business.type;
  // The figures are full analytics (GROWTH, plans v2). A plan denial keeps
  // the hub open for the role, with GST and the exports that aren't
  // plan-gated, and a "Full analytics is on Growth" notice for the figures.
  const report = caps.result('analytics.report');
  const planLocked = !report.allowed && report.reason === 'plan';
  return {
    reports: {
      allowed: report.allowed || planLocked,
      figures: report.allowed,
      planLocked,
      owner: OWNER_ROLES.includes(data.context.role as UserRole),
      full: allowed('analytics.sales'),
      exportCsv: allowed('analytics.report.export'),
      // CQ-21: the day close (Z report), MANAGER and above only.
      dayClose: allowed('analytics.dayclose'),
      builder: allowed('analytics.query'),
      saved: allowed('analytics.saved'),
      deleteSaved: allowed('analytics.saved.remove'),
      assistant: allowed('home.assistant'),
      gst: allowed('gst.summary'),
      // RX-33: salesperson sales + commission (MANAGER+ and ACCOUNTANT).
      salespeople: allowed('analytics.salespeople'),
      // RX-46: Reports › Retail (MANAGER+ and ACCOUNTANT), retail outlets only.
      retail: allowed('analytics.retail') && verticalOf(type) === 'retail',
      exportsPage: allowed('exports.accounting'),
      accountingHistory: allowed('exports.accounting'),
      quick: {
        sales: allowed('analytics.quick.sales'),
        payments: allowed('payments.export'),
        expenses: allowed('exports.expenses'),
        inventory: allowed('analytics.quick.inventory'),
        team: allowed('analytics.quick.team'),
        customers: allowed('analytics.quick.customers'),
      },
      labels: {
        orders: getResourceLabel(type, 'operations'),
        catalog: getResourceLabel(type, 'catalog'),
      },
    },
  };
};
