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
  // RX-29 (lane E projects them). A goods receipt (doc id =
  // `purchase_receipts.id`): stock in at landed cost against Goods received
  // not invoiced, enqueued by both receive paths. A stock movement with no
  // document of its own (doc id = the `stock_transactions.id` of a manual
  // row, or the production batch id shared by a batch's rows), enqueued by
  // `postMovements` itself. A supplier's opening payable (doc id =
  // `suppliers.id`), enqueued when it is written or the supplier is deleted.
  'goods_receipt',
  'stock_movement',
  'supplier_opening',
  // RX-48 (lane T writes, lane E's projector posts): stored value. A wallet
  // entry that moves money into the wallet outside an order (doc id =
  // `wallet_entries.id`: a top-up is Dr cash/UPI/card, Cr Customer wallets;
  // an exchange slip moved into a wallet is Dr Return credit, Cr Customer
  // wallets) and a gift voucher (doc id = `gift_vouchers.id`: its sale, a
  // paid-back or forfeited void and its expiry). Spends, refunds and returns
  // to the wallet post with the order they belong to.
  'wallet_entry',
  'gift_voucher',
  // RX-45: a business's opening balances as at its go-live date, one journal
  // entry (doc id = `ledger_openings.id`), enqueued when they are posted.
  'opening_balance',
] as const;
export type AccountingDocType = (typeof ACCOUNTING_DOC_TYPES)[number];

/** The lane that writes each document (and owns its enqueue call). */
export const ACCOUNTING_DOC_TYPE_LANE: Readonly<Record<AccountingDocType, 'A' | 'S' | 'E' | 'T'>> = {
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
  goods_receipt: 'A',
  stock_movement: 'S',
  supplier_opening: 'A',
  wallet_entry: 'T',
  gift_voucher: 'T',
  opening_balance: 'E',
};

export function isAccountingDocType(value: unknown): value is AccountingDocType {
  return typeof value === 'string' && (ACCOUNTING_DOC_TYPES as readonly string[]).includes(value);
}
