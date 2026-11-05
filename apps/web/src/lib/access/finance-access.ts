import type { BusinessContext } from '@ocopus/client-core';
import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type {
  BooksAccess,
  DrawerAccess,
  ExpensesAccess,
  ExportsAccess,
  GstAccess,
  PaymentsAccess,
  ReceivablesAccess,
  StoredValueAccess,
} from '$lib/finance/access';

/**
 * What the caller may do in Finance phase A (finance-brief §3), read from
 * the caller's evaluated capability set (`payments.*`, `drawer.*`,
 * `expenses.*`, `gst.*`, `exports.*`). STAFF read payments only as their own
 * shift (D12): the list route admits them, the summary route doesn't, and
 * that difference is the view.
 */
export function paymentsAccess(set: UiCapabilitySet): PaymentsAccess {
  const caps = uiCapabilities(set);
  const summary = caps.result('payments.summary');
  const list = caps.result('payments.list');
  return {
    full: summary.allowed,
    ownShift: !summary.allowed && list.allowed,
    reason: summary.allowed || list.allowed ? null : (summary.reason ?? list.reason),
    exportCsv: caps.allowed('payments.export'),
    refund: caps.allowed('payments.refund'),
    upiVerify: caps.allowed('payments.upiVerify'),
    upiDecide:
      caps.allowed('payments.upiVerify.decide') && caps.allowed('payments.upiVerify.dispute'),
  };
}

export function drawerAccess(set: UiCapabilitySet): DrawerAccess {
  const caps = uiCapabilities(set);
  const current = caps.result('drawer.current');
  return {
    read: current.allowed,
    reason: current.allowed ? null : current.reason,
    open: caps.allowed('drawer.open'),
    close: caps.allowed('drawer.close'),
    history: caps.allowed('drawer.history'),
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
export function expensesAccess(set: UiCapabilitySet): ExpensesAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const read = caps.result('expenses.list');
  const create = caps.result('expenses.create');
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    summary: read.allowed && allowed('expenses.summary'),
    graceReadOnly: read.allowed && !create.allowed && create.reason === 'grace_readonly',
    create: create.allowed,
    edit: allowed('expenses.edit'),
    approve: allowed('expenses.approve'),
    queue: allowed('expenses.pending'),
    markPaid: allowed('expenses.markPaid'),
    remove: allowed('expenses.remove'),
    stopRepeat: allowed('expenses.stopRepeat'),
    categories: allowed('expenses.categories.create'),
    deleteCategory: allowed('expenses.categories.remove'),
    exportCsv: allowed('expenses.export'),
    canEnableFeature: allowed('business.features.enable'),
  };
}

/**
 * GST (finance-brief §5.4): MANAGER+ and ACCOUNTANT read the summary; it
 * exists only for a GST-registered business. "Tax settings" links for whoever
 * may save them (MANAGER+, never the accountant).
 */
export function gstAccess(context: BusinessContext, set: UiCapabilitySet): GstAccess {
  const caps = uiCapabilities(set);
  const read = caps.result('gst.summary');
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    registered: context.business.gst,
    exportCsv: caps.allowed('gst.export'),
    settings: caps.allowed('gst.settings'),
    gstr1: caps.allowed('gst.gstr1'),
    gstr3b: caps.allowed('gst.gstr3b'),
    gstr2b: caps.allowed('gst.gstr2b'),
    gstr2bImport: caps.allowed('gst.gstr2b.import'),
    einvoice: {
      read: caps.allowed('gst.einvoice.read'),
      export: caps.allowed('gst.einvoice.export'),
      import: caps.allowed('gst.einvoice.import'),
      cancel: caps.allowed('gst.einvoice.cancel'),
    },
    ewayBill: {
      read: caps.allowed('gst.ewayBill.read'),
      export: caps.allowed('gst.ewayBill.export'),
      import: caps.allowed('gst.ewayBill.import'),
      transport: caps.allowed('gst.ewayBill.transport'),
      cancel: caps.allowed('gst.ewayBill.cancel'),
    },
  };
}

/**
 * Exports (finance-brief §5.5, D3, D16): one page for every finance export,
 * each section shown only when its route admits the caller.
 */
export function exportsAccess(context: BusinessContext, set: UiCapabilitySet): ExportsAccess {
  const caps = uiCapabilities(set);
  const accounting = caps.result('exports.accounting');
  const taxReturn = caps.result('gst.export');
  const payments = caps.result('payments.export');
  const expenses = caps.result('exports.expenses');
  const any = accounting.allowed || taxReturn.allowed || payments.allowed || expenses.allowed;
  return {
    read: any,
    reason: any ? null : (accounting.reason ?? taxReturn.reason),
    gst: context.business.gst,
    taxReturn: taxReturn.allowed,
    payments: payments.allowed,
    expenses: expenses.allowed,
    accounting: accounting.allowed,
    generate: caps.allowed('exports.generate'),
    taxSettings: caps.allowed('gst.settings'),
  };
}

/**
 * Books (RX-30): the `books.*` ids. Read and export are MANAGER+ and the
 * accountant; the period lock is set by owners and the accountant. A Pro
 * feature on a lower plan reads as `plan` (explained), off as
 * `feature_disabled`.
 */
export function booksAccess(set: UiCapabilitySet): BooksAccess {
  const caps = uiCapabilities(set);
  const read = caps.result('books.read');
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    exportCsv: read.allowed && caps.allowed('books.export'),
    lockHistory: read.allowed && caps.allowed('books.periodLock.history'),
    setLock: read.allowed && caps.allowed('books.periodLock.set'),
    tallyHistory: read.allowed && caps.allowed('books.tally.history'),
    tallyExport: read.allowed && caps.allowed('books.tally.export'),
    canEnableFeature: caps.allowed('business.features.enable'),
    customers: read.allowed && caps.allowed('customers.list'),
    balanceSheet: read.allowed && caps.allowed('books.balanceSheet'),
    opening: read.allowed && caps.allowed('books.opening.read'),
    openingSave: read.allowed && caps.allowed('books.opening.save'),
    openingPost: read.allowed && caps.allowed('books.opening.post'),
    closePeriod: read.allowed && caps.allowed('books.close.set'),
    reopenPeriod: read.allowed && caps.allowed('books.close.reopen'),
  };
}

/**
 * RX-48: gift vouchers and store credit. Lists and the liability (MANAGER+,
 * ACCOUNTANT) behind `storedValue.read`; selling a voucher MANAGER+ and
 * STAFF; void and replace MANAGER+.
 */
export function storedValueAccess(set: UiCapabilitySet): StoredValueAccess {
  const caps = uiCapabilities(set);
  const read = caps.result('storedValue.read');
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    issue: caps.allowed('pos.voucherIssue'),
    void: caps.allowed('storedValue.vouchers.void'),
    replace: caps.allowed('storedValue.vouchers.replace'),
  };
}

/**
 * RX-31: receivables on account. Reads (MANAGER+, ACCOUNTANT) behind
 * `receivables.read`; receipts MANAGER+ and ACCOUNTANT (QA-F3), credit
 * terms MANAGER+. STAFF never see these money figures (the till only asks
 * whether a bill fits).
 */
export function receivablesAccess(set: UiCapabilitySet): ReceivablesAccess {
  const caps = uiCapabilities(set);
  const read = caps.result('receivables.read');
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    statement: caps.allowed('receivables.statement'),
    setCredit: caps.allowed('receivables.credit.set'),
    receive: caps.allowed('receivables.receipts.create'),
    // QA-F3: cash into the till's drawer only for those who run the drawer
    // (the accountant records office cash).
    drawerCash: caps.allowed('drawer.open'),
    // RX-31b: the receipts list (bookkeeping roles) and voiding one (MANAGER+).
    receipts: caps.allowed('receivables.receipts.list'),
    voidReceipt: caps.allowed('receivables.receipts.void'),
    // RX-69: dues reminders.
    remind: caps.allowed('receivables.reminders.send'),
    reminderLog: caps.allowed('receivables.reminders.log'),
    reminderSettings: caps.allowed('receivables.reminders.settings'),
    reminderSchedule: caps.allowed('receivables.reminders.schedule'),
  };
}
