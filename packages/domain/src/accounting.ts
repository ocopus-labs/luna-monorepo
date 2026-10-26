/**
 * The accounting outbox (retail-erp-plan §6 RX-01): every money document that
 * moves the books enqueues `(doc_type, doc_id, version)` in
 * `accounting_outbox` inside its own transaction (`enqueueAccounting`,
 * `apps/api/src/lib/accounting`). Lane E's projector (RX-28/29) turns each row
 * into a balanced journal entry, idempotent on doc + version; a changed
 * document enqueues a higher version and the projector reverses the old entry.
 *
 * Reserved up front so the lanes never edit this list in parallel. A lane may
 * enqueue its types before the projector exists: rows just wait, unprojected.
 */
export const ACCOUNTING_DOC_TYPES = [
  // Sales side (lane E projects from RX-28).
  'sales_invoice',
  'sales_payment',
  'credit_note',
  'refund',
  'return_credit',
  'customer_receipt',
  'expense',
  // Purchase side (lane A posts, RX-05..07).
  'purchase_bill',
  'debit_note',
  'vendor_payment',
  // Stock movement (lane S posts, RX-09/11/12).
  'transfer_challan',
  'transfer_invoice',
  // RX-12: doc id = `stock_counts.id` of a posted count that moved stock;
  // the projector reads its `count_variance` ledger rows (source
  // `count_line`, signed value at WAC, reason code per line). Manual
  // adjustments don't enqueue (yet); a later writer needs its own type or an
  // id the projector can tell apart.
  'stock_adjustment',
] as const;
export type AccountingDocType = (typeof ACCOUNTING_DOC_TYPES)[number];

/** The lane that writes each document (and owns its enqueue call). */
export const ACCOUNTING_DOC_TYPE_LANE: Readonly<Record<AccountingDocType, 'A' | 'S' | 'E'>> = {
  sales_invoice: 'E',
  sales_payment: 'E',
  credit_note: 'E',
  refund: 'E',
  return_credit: 'E',
  customer_receipt: 'E',
  expense: 'E',
  purchase_bill: 'A',
  debit_note: 'A',
  vendor_payment: 'A',
  transfer_challan: 'S',
  transfer_invoice: 'S',
  stock_adjustment: 'S',
};

export function isAccountingDocType(value: unknown): value is AccountingDocType {
  return typeof value === 'string' && (ACCOUNTING_DOC_TYPES as readonly string[]).includes(value);
}
