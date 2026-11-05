import { defaultFinancialYearStart, type CapabilityReason } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/** Payments (finance-brief §3, §5.1), as plain flags from `$lib/access/finance-access`. */
export interface PaymentsAccess {
  /** The full page: summary, method mix, every payment (MANAGER+, ACCOUNTANT). */
  readonly full: boolean;
  /** The STAFF own-shift view (D12): their payments since clock-in, no figures. */
  readonly ownShift: boolean;
  readonly reason: CapabilityReason | null;
  readonly exportCsv: boolean;
  readonly refund: boolean;
  /** OFF-06: Payments › UPI to verify (MANAGER+). */
  readonly upiVerify: boolean;
  readonly upiDecide: boolean;
}

/** The cash drawer (finance-brief §3, §5.2). */
export interface DrawerAccess {
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  readonly open: boolean;
  readonly close: boolean;
  /** History and session detail (MANAGER+). */
  readonly history: boolean;
}

/** Expenses (finance-brief §3, §5.3), as plain flags from `$lib/access/finance-access`. */
export interface ExpensesAccess {
  readonly read: boolean;
  /** Why `read` is false (`feature_disabled` renders the feature-off state). */
  readonly reason: CapabilityReason | null;
  /**
   * Business-wide totals: the day's figure strip, Month and Range (MANAGER+,
   * ACCOUNTANT). Without it the list is the caller's own expenses only.
   */
  readonly summary: boolean;
  /** The feature is in its grace period: reads stay, writes are disabled. */
  readonly graceReadOnly: boolean;
  readonly create: boolean;
  readonly edit: boolean;
  readonly approve: boolean;
  /** The approval queue (MANAGER+). */
  readonly queue: boolean;
  readonly markPaid: boolean;
  readonly remove: boolean;
  readonly stopRepeat: boolean;
  /** Add and edit categories (MANAGER+). */
  readonly categories: boolean;
  readonly deleteCategory: boolean;
  readonly exportCsv: boolean;
  readonly canEnableFeature: boolean;
}

/** GST (finance-brief §5.4). */
export interface GstAccess {
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  /** Tax on with the `gst_india` regime; otherwise the page explains GST. */
  readonly registered: boolean;
  readonly exportCsv: boolean;
  /** May open Settings → Tax (MANAGER+). */
  readonly settings: boolean;
  /**
   * RX-24: e-invoice by manual bulk upload (MANAGER+, the `einvoice`
   * feature on): list, download the IRP file, import the response, cancel.
   */
  /** RX-26: GSTR-1 per GSTIN (the GST report roles; never plan-gated). */
  readonly gstr1: boolean;
  /** RX-27: GSTR-3B + ITC register per GSTIN (the GST report roles; never plan-gated). */
  readonly gstr3b: boolean;
  /** RX-50: GSTR-2B reconciliation per GSTIN, and importing the statement (the GST report roles; never plan-gated). */
  readonly gstr2b: boolean;
  readonly gstr2bImport: boolean;
  readonly einvoice: {
    readonly read: boolean;
    readonly export: boolean;
    readonly import: boolean;
    readonly cancel: boolean;
  };
  /**
   * RX-25: e-way bill by manual bulk upload (MANAGER+, the `einvoice`
   * feature on): list, transport details, download the bulk and Part-B
   * files, import the result, cancel.
   */
  readonly ewayBill: {
    readonly read: boolean;
    readonly export: boolean;
    readonly import: boolean;
    readonly transport: boolean;
    readonly cancel: boolean;
  };
}

/** Exports (finance-brief §5.5): one flag per section. */
export interface ExportsAccess {
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  readonly gst: boolean;
  readonly taxReturn: boolean;
  readonly payments: boolean;
  readonly expenses: boolean;
  readonly accounting: boolean;
  readonly generate: boolean;
  readonly taxSettings: boolean;
}

/**
 * Books (RX-30, `accounting-ledgers`, Pro): MANAGER+ and the accountant read
 * and export; owners and the accountant set the period lock. STAFF never.
 */
export interface BooksAccess {
  readonly read: boolean;
  /** Why `read` is false (`feature_disabled`, `plan`, `role`, …). */
  readonly reason: CapabilityReason | null;
  readonly exportCsv: boolean;
  readonly lockHistory: boolean;
  readonly setLock: boolean;
  /** RX-32: sees Books › Export to Tally (the file history). */
  readonly tallyHistory: boolean;
  /** RX-32: may create a Tally file. */
  readonly tallyExport: boolean;
  /** Owners: may turn the feature on or change the plan. */
  readonly canEnableFeature: boolean;
  /** May search customers for a customer's statement on Debtors. */
  readonly customers: boolean;
  /** RX-45: Books › Balance sheet. */
  readonly balanceSheet: boolean;
  /** RX-45: sees Books › Opening balances. */
  readonly opening: boolean;
  /** RX-45: may save the opening balances as a draft (MANAGER+, accountant). */
  readonly openingSave: boolean;
  /** RX-45: may post them (the owner). */
  readonly openingPost: boolean;
  /** RX-45: may close a month (owners and the accountant). */
  readonly closePeriod: boolean;
  /** RX-45: may reopen a closed month (the owner, with a reason). */
  readonly reopenPeriod: boolean;
}

/** RX-48: Finance › Gift vouchers & store credit. */
export interface StoredValueAccess {
  /** MANAGER+ and ACCOUNTANT: vouchers, wallets, the liability. */
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  /** Sell a voucher (MANAGER+ and STAFF; not the accountant). */
  readonly issue: boolean;
  /** MANAGER+: cancel a voucher (paid back or forfeited). */
  readonly void: boolean;
  /** MANAGER+: a new code for a lost one. */
  readonly replace: boolean;
}

/** RX-31: receivables on account (Finance › Receivables, a customer's account). */
export interface ReceivablesAccess {
  /** MANAGER+ and ACCOUNTANT: who owes what, ageing, a customer's account. */
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  readonly statement: boolean;
  /** MANAGER+: credit limit and credit days. */
  readonly setCredit: boolean;
  /** MANAGER+ and ACCOUNTANT (QA-F3): record a payment, apply an advance. */
  readonly receive: boolean;
  /** QA-F3: may put a cash receipt into the till's drawer (not the accountant). */
  readonly drawerCash: boolean;
  /** RX-31b: Finance › Receivables › Receipts (MANAGER+ and ACCOUNTANT). */
  readonly receipts: boolean;
  /** RX-31b: MANAGER+: void a receipt entered by mistake. */
  readonly voidReceipt: boolean;
  /** RX-69: preview and send a dues reminder (MANAGER+ and ACCOUNTANT). */
  readonly remind: boolean;
  /** RX-69: a customer's reminder log. */
  readonly reminderLog: boolean;
  /** RX-69: read the reminder schedule. */
  readonly reminderSettings: boolean;
  /** RX-69: change the schedule (MANAGER+). */
  readonly reminderSchedule: boolean;
}

export interface FinancePage {
  readonly businessId: string;
  readonly businessName: string;
  readonly tenant: string;
  readonly timezone: string;
  readonly currency: string;
  readonly userId: string;
  readonly role: string;
  /** Month (1–12) the financial year starts in. */
  readonly fyStartMonth: number;
}

export function financePage(data: {
  outcome: string;
  context?: {
    role: string;
    business: {
      id: string;
      name: string;
      type: string;
      slug: string;
      timezone: string;
      currency: string;
      fyStartMonth?: number;
    };
  };
  user?: { id: string };
}): FinancePage | null {
  if (data.outcome !== 'ok' || !data.context || !data.user) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    tenant: tenantBase(b.type, b.slug),
    timezone: b.timezone,
    currency: b.currency,
    userId: data.user.id,
    role: data.context.role,
    fyStartMonth: b.fyStartMonth ?? defaultFinancialYearStart({ currency: b.currency }),
  };
}
