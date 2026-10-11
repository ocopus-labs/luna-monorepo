import type { BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type {
  DrawerAccess,
  ExpensesAccess,
  ExportsAccess,
  GstAccess,
  PaymentsAccess,
} from '$lib/finance/access';

/**
 * What the caller may do in Finance phase A (finance-brief §3), from the
 * generated capability map on the server so the manifest never reaches the
 * browser. STAFF read payments only as their own shift (D12): the list route
 * admits them, the summary route doesn't, and that difference is the view.
 */
export function paymentsAccess(context: BusinessContext): PaymentsAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const summary = check(businessRoute('payments/summary'));
  const list = check(businessRoute('payments'));
  return {
    full: summary.allowed,
    ownShift: !summary.allowed && list.allowed,
    reason: summary.allowed || list.allowed ? null : (summary.reason ?? list.reason),
    exportCsv: check(businessRoute('payments/export')).allowed,
    refund: check(businessRoute('payments/:paymentId/refund', 'POST')).allowed,
  };
}

export function drawerAccess(context: BusinessContext): DrawerAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const current = check(businessRoute('cash-drawer/current'));
  return {
    read: current.allowed,
    reason: current.allowed ? null : current.reason,
    open: check(businessRoute('cash-drawer/open', 'POST')).allowed,
    close: check(businessRoute('cash-drawer/close', 'POST')).allowed,
    history: check(businessRoute('cash-drawer/history')).allowed,
    // The blind count (D7) is the API's: STAFF responses carry `blind: true`
    // and no expected amount, difference, totals or movements.
  };
}

/**
 * Expenses (finance-brief §3, §5.3): every member of a business with the
 * `expenses` feature reads; STAFF add and read only their own (no totals);
 * MANAGER+ edit, approve, reject and manage categories; owners mark paid and
 * delete; ACCOUNTANT reads and exports (D3). A feature in grace keeps reads
 * and disables every write.
 */
export function expensesAccess(context: BusinessContext): ExpensesAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const read = check(businessRoute('expenses'));
  const create = check(businessRoute('expenses', 'POST'));
  const approve = check(businessRoute('expenses/:id/approve', 'POST'));
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    summary: read.allowed && check(businessRoute('expenses/summary')).allowed,
    graceReadOnly: read.allowed && !create.allowed && create.reason === 'grace_readonly',
    create: create.allowed,
    edit: check(businessRoute('expenses/:id', 'PATCH')).allowed,
    approve: approve.allowed,
    queue: check(businessRoute('expenses/pending')).allowed,
    markPaid: check(businessRoute('expenses/:id/mark-paid', 'POST')).allowed,
    remove: check(businessRoute('expenses/:id', 'DELETE')).allowed,
    stopRepeat: check(businessRoute('expenses/:id/recurring', 'PATCH')).allowed,
    categories: check(businessRoute('expenses/categories', 'POST')).allowed,
    deleteCategory: check(businessRoute('expenses/categories/:id', 'DELETE')).allowed,
    exportCsv: check(businessRoute('expenses/export')).allowed,
    canEnableFeature: can(ctx, { route: businessRoute('features/enable', 'POST') }).allowed,
  };
}

/**
 * GST (finance-brief §5.4): MANAGER+ and ACCOUNTANT read the summary; it
 * exists only for a GST-registered business. "Tax settings" links for whoever
 * may save them (MANAGER+, never the accountant).
 */
export function gstAccess(context: BusinessContext): GstAccess {
  const ctx = capabilityContext(context);
  const read = can(ctx, { route: businessRoute('tax/gst-summary') });
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    registered: context.business.gst,
    exportCsv: can(ctx, { route: businessRoute('tax/export') }).allowed,
    settings: can(ctx, { route: businessRoute('tax/settings', 'PUT'), write: true }).allowed,
  };
}

/**
 * Exports (finance-brief §5.5, D3, D16): one page for every finance export,
 * each section shown only when its route admits the caller.
 */
export function exportsAccess(context: BusinessContext): ExportsAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const accounting = check(businessRoute('accounting/exports'));
  const taxReturn = check(businessRoute('tax/export'));
  const payments = check(businessRoute('payments/export'));
  const expenses = can(ctx, { route: businessRoute('expenses/export'), features: ['expenses'] });
  const any = accounting.allowed || taxReturn.allowed || payments.allowed || expenses.allowed;
  return {
    read: any,
    reason: any ? null : (accounting.reason ?? taxReturn.reason),
    gst: context.business.gst,
    taxReturn: taxReturn.allowed,
    payments: payments.allowed,
    expenses: expenses.allowed,
    accounting: accounting.allowed,
    generate: check(businessRoute('accounting/export', 'POST')).allowed,
    taxSettings: check(businessRoute('tax/settings', 'PUT')).allowed,
  };
}
