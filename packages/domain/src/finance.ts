/**
 * Finance vocabulary shared by the API and the web app (PRD 13, finance-brief).
 *
 * Cash-drawer denominations, the variance-note threshold (D6), the finance
 * date-range limit, and the payment-list scopes. The API validates against
 * these and the web renders from them, so the two can't drift.
 */

/** One note or coin the close-drawer count offers. */
export interface Denomination {
  /** Stable key used in `CloseDrawerDto.denominations` (`note_500`, `coin_1`). */
  readonly key: string;
  /** Face value in major units (₹500 → 500). */
  readonly value: number;
  readonly kind: 'note' | 'coin';
}

const note = (value: number): Denomination => ({ key: `note_${value}`, value, kind: 'note' });
const coin = (value: number): Denomination => ({ key: `coin_${value}`, value, kind: 'coin' });

/**
 * Denominations by ISO 4217 code, largest first. A currency missing here has
 * no count mode: the drawer closes with an entered total only.
 *
 * INR: ₹10 exists as both a note and a coin, which is why keys carry the kind.
 */
export const DENOMINATION_SETS: Readonly<Record<string, readonly Denomination[]>> = {
  INR: [
    note(500),
    note(200),
    note(100),
    note(50),
    note(20),
    note(10),
    coin(10),
    coin(5),
    coin(2),
    coin(1),
  ],
};

/** The denomination set for a currency, or `null` when it has none. */
export function denominationsFor(currency: string | null | undefined): readonly Denomination[] | null {
  if (!currency) return null;
  return DENOMINATION_SETS[currency.toUpperCase()] ?? null;
}

/**
 * Sum a denomination count in minor units (paise), so `0.1 + 0.2` style float
 * error can't creep in. Unknown keys are ignored here; the API rejects them.
 */
export function denominationTotalMinor(
  counts: Readonly<Record<string, number>>,
  set: readonly Denomination[],
): number {
  let total = 0;
  for (const d of set) {
    const n = counts[d.key];
    if (typeof n === 'number' && Number.isFinite(n)) total += Math.round(d.value * 100) * n;
  }
  return total;
}

/**
 * Variance-note threshold (finance-brief D6), in major units of the drawer's
 * currency: a close whose difference is at least this much must carry a note.
 * Smaller differences may close without one.
 */
export const DRAWER_VARIANCE_NOTE_THRESHOLDS: Readonly<Record<string, number>> = {
  INR: 100,
};

/** Default when a currency has no entry: 100 major units. */
export const DEFAULT_DRAWER_VARIANCE_NOTE_THRESHOLD = 100;

export function drawerVarianceNoteThreshold(currency: string | null | undefined): number {
  const code = currency?.toUpperCase();
  return (code && DRAWER_VARIANCE_NOTE_THRESHOLDS[code]) || DEFAULT_DRAWER_VARIANCE_NOTE_THRESHOLD;
}

/** True when a close with this difference needs a note (compared in minor units). */
export function drawerNoteRequired(difference: number, currency: string | null | undefined): boolean {
  const minor = Math.abs(Math.round(difference * 100));
  return minor >= Math.round(drawerVarianceNoteThreshold(currency) * 100);
}

/** Longest finance range, inclusive of both ends (BE-FIN-05). */
export const FINANCE_RANGE_MAX_DAYS = 366;

/** Row limit for a CSV export; above it the API answers 413 `EXPORT_TOO_LARGE`. */
export const FINANCE_EXPORT_MAX_ROWS = 50_000;

/**
 * `GET …/payments?scope=` values. `own_shift` is the STAFF view (D12): the
 * caller's own payments since their clock-in (else the business day), with
 * customer details masked.
 */
export const PAYMENT_LIST_SCOPES = ['own_shift'] as const;
export type PaymentListScope = (typeof PAYMENT_LIST_SCOPES)[number];

/** Close-note limit, shared by the dialog and the DTO. */
export const DRAWER_NOTE_MAX_LENGTH = 500;

/** Refund reason limit (BE-FIN-34). */
export const REFUND_REASON_MAX_LENGTH = 500;

/** Expense rejection reason limit (PRD 13 §5.3, the reject dialog). */
export const EXPENSE_REJECT_REASON_MAX_LENGTH = 500;

/**
 * Category colours an expense category may take: the chart tokens, so a
 * category reads the same in light and dark and in every business palette.
 * Older rows may still hold a `#rrggbb` hex; the API accepts both.
 */
export const EXPENSE_CATEGORY_COLORS = [
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'chart-7',
  'chart-8',
] as const;
export type ExpenseCategoryColor = (typeof EXPENSE_CATEGORY_COLORS)[number];

/**
 * Who has to approve a pending expense (finance-brief D8, as amended
 * 2026-10-09): a manager's expense goes to an owner; a staff member's to any
 * manager or owner. An owner's own expense never waits: it is saved
 * approved.
 */
export const EXPENSE_PENDING_APPROVERS = ['owner', 'manager_or_owner'] as const;
export type ExpensePendingApprover = (typeof EXPENSE_PENDING_APPROVERS)[number];

/** Roles whose expenses are approved as they are added or edited (D8). */
export const EXPENSE_SELF_APPROVING_ROLES = [
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
] as const;

/** Roles that may approve a `manager_or_owner` expense; `owner` ones need the first three. */
export const EXPENSE_APPROVER_ROLES = [
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
  'manager',
] as const;

/**
 * Who has to approve an expense added or edited by `role`, or `null` when it
 * is approved straight away (an owner).
 */
export function expensePendingApprover(role: string | null | undefined): ExpensePendingApprover | null {
  if ((EXPENSE_SELF_APPROVING_ROLES as readonly string[]).includes(role ?? '')) return null;
  return role === 'manager' ? 'owner' : 'manager_or_owner';
}

/** True when `role` may decide on an expense waiting for `approver`. */
export function canDecideExpense(
  role: string | null | undefined,
  approver: ExpensePendingApprover | null | undefined,
): boolean {
  const r = role ?? '';
  if (approver === 'owner') return (EXPENSE_SELF_APPROVING_ROLES as readonly string[]).includes(r);
  return (EXPENSE_APPROVER_ROLES as readonly string[]).includes(r);
}

// ── Phase C: GST and exports (finance-brief §5.4, §5.5) ────────────────

/**
 * GSTR-1 B2C large (B2CL): an inter-state invoice to an unregistered buyer
 * whose invoice value is above this, in rupees, is reported invoice by
 * invoice; everything else unregistered is B2C small, in aggregate. ₹1 lakh
 * since 1 August 2024 (it was ₹2.5 lakh). A restaurant is intra-state, so this
 * rarely applies.
 */
export const GST_B2CL_INVOICE_THRESHOLD = 100_000;

/**
 * Accounting-software export targets, in the order the Exports page offers
 * them (Tally first for India). The API accepts exactly these
 * (`AccountingService.SUPPORTED_PROVIDERS`).
 */
export const ACCOUNTING_PROVIDERS = [
  { id: 'tally', label: 'Tally (XML)', format: 'xml', extension: 'xml' },
  { id: 'zoho', label: 'Zoho Books (CSV)', format: 'csv', extension: 'csv' },
  { id: 'generic', label: 'Generic CSV', format: 'csv', extension: 'csv' },
  { id: 'quickbooks', label: 'QuickBooks (IIF)', format: 'iif', extension: 'iif' },
  { id: 'xero', label: 'Xero (CSV)', format: 'csv', extension: 'csv' },
] as const;
export type AccountingProviderId = (typeof ACCOUNTING_PROVIDERS)[number]['id'];
export const ACCOUNTING_PROVIDER_IDS: readonly AccountingProviderId[] = ACCOUNTING_PROVIDERS.map(
  (p) => p.id,
);

/**
 * An accounting export's state: `generating` while it is built, `ready` once
 * the file is stored (it stays downloadable after the first download,
 * BE-FIN-19; `downloaded` is only on rows from before that), `failed` with a
 * reason.
 */
export const ACCOUNTING_EXPORT_STATUSES = ['generating', 'ready', 'downloaded', 'failed'] as const;
export type AccountingExportStatus = (typeof ACCOUNTING_EXPORT_STATUSES)[number];

/** Tax-return export formats (`GET …/tax/export?format=`). */
export const TAX_EXPORT_FORMATS = ['json', 'csv'] as const;
export type TaxExportFormat = (typeof TAX_EXPORT_FORMATS)[number];
