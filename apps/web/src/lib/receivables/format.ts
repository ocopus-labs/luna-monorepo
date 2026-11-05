import { CUSTOMER_RECEIPT_METHODS, type CustomerReceiptMethod } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * Words for the receivables screens (RX-31). The server decides every
 * amount: what each bill still owes, the allocation, the ageing and the
 * statement's running balance. Ageing bucket words are the payables' ones.
 */

const METHOD: Record<CustomerReceiptMethod, () => string> = {
  cash: m.inv_pay_method_cash,
  upi: m.inv_pay_method_upi,
  card: m.finance_method_card,
  bank_transfer: m.inv_pay_method_bank_transfer,
  cheque: m.inv_pay_method_cheque,
};

export function receiptMethodLabel(v: string): string {
  return (METHOD as Record<string, () => string>)[v]?.() ?? v;
}

export function receiptMethodOptions(): Array<{ value: CustomerReceiptMethod; label: string }> {
  return CUSTOMER_RECEIPT_METHODS.map((v) => ({ value: v, label: METHOD[v]() }));
}

export const RECEIVABLE_FILTERS = [
  { id: 'all', label: () => m.finance_recv_filter_all() },
  { id: 'owing', label: () => m.finance_recv_filter_owing() },
  { id: 'overdue', label: () => m.finance_recv_filter_overdue() },
  { id: 'credit', label: () => m.finance_recv_filter_credit() },
  // RX-69: late past the reminder days and not reminded this week.
  { id: 'remind', label: () => m.finance_dues_filter_remind() },
] as const;
export type ReceivableFilterId = (typeof RECEIVABLE_FILTERS)[number]['id'];

export function statementKindLabel(k: string): string {
  switch (k) {
    case 'opening':
      return m.finance_recv_kind_opening();
    case 'invoice':
      return m.finance_recv_kind_invoice();
    case 'credit_note':
      return m.finance_recv_kind_credit_note();
    case 'receipt':
      return m.finance_recv_kind_receipt();
    default:
      return k;
  }
}
