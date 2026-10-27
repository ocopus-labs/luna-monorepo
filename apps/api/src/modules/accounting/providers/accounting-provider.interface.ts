import { isNonMoneyMethod } from '@ocopus/domain';

/**
 * ORD-5: the ledger return credit lives in. An `exchange_credit` refund
 * (goods back as credit) credits it and a `return_credit` payment (credit
 * spent on a new sale) debits it: neither touches Cash or Bank.
 */
export const RETURN_CREDIT_LEDGER = 'Return Credit';

/**
 * RX-31: a bill put on the customer's account (and a refund back onto it)
 * stays in Sundry Debtors: no money ledger moves.
 */
export const ON_ACCOUNT_LEDGER = 'Sundry Debtors';

/**
 * RX-48: store credit spent (or refunded back to the wallet) and gift
 * vouchers redeemed (or refunded back onto one) move the liability, never
 * Cash or Bank. Names match the RX-28 chart heads.
 */
export const STORE_CREDIT_LEDGER = 'Customer wallets (store credit)';
export const GIFT_VOUCHER_LEDGER = 'Gift vouchers outstanding';

/**
 * The money ledger a payment or refund posts to: the return-credit liability
 * for the non-money methods (ORD-5), otherwise `moneyLedger`.
 */
export function ledgerForMethod(method: string, moneyLedger: string): string {
  if (method === 'on_account') return ON_ACCOUNT_LEDGER;
  // RX-48: stored value is held in its own liability ledger.
  if (method === 'store_credit') return STORE_CREDIT_LEDGER;
  if (method === 'gift_voucher') return GIFT_VOUCHER_LEDGER;
  return isNonMoneyMethod(method) ? RETURN_CREDIT_LEDGER : moneyLedger;
}

/**
 * What an accounting export carries (finance-brief §5.5, BE-FIN-05/-07).
 * Every row has a `dateKey` (`YYYY-MM-DD`) already in the business timezone:
 * providers format that key and never read a clock or a server-local date.
 * Amounts are numbers rounded to the paisa by the service.
 */
export interface AccountingExportData {
  businessName: string;
  currency: string;
  timeZone: string;
  /** First and last day, inclusive. */
  from: string;
  to: string;
  /** Invoiced orders (settled), dated by their invoice date (D10). */
  orders: AccountingOrder[];
  /** Payments that took money (completed, refunded since or not). */
  payments: AccountingPayment[];
  /** Approved and paid expenses only. */
  expenses: AccountingExpense[];
  /** Completed refunds, dated when refunded. */
  refunds: AccountingRefund[];
}

export interface AccountingOrder {
  orderNumber: string;
  invoiceNumber: string;
  dateKey: string;
  subtotal: number;
  discount: number;
  serviceCharge: number;
  /** subtotal − discount + service charge: what the tax was computed on. */
  taxableValue: number;
  tax: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  status: string;
  paymentStatus: string;
  orderType: string;
  customerName: string;
}

export interface AccountingPayment {
  paymentNumber: string;
  dateKey: string;
  orderNumber: string;
  amount: number;
  method: string;
  status: string;
  /** The tax inside this payment: the order's tax pro-rata to amount / total. */
  taxAmount: number;
}

export interface AccountingExpense {
  dateKey: string;
  title: string;
  category: string;
  vendor: string;
  amount: number;
  taxAmount: number;
  paymentMethod: string;
  status: string;
}

export interface AccountingRefund {
  dateKey: string;
  paymentNumber: string;
  amount: number;
  reason: string;
  method: string;
  /** GST credit-note number, when the refund was issued one. */
  creditNoteNumber?: string | null;
}

export interface AccountingProvider {
  readonly name: string;
  readonly format: string;
  generateExport(data: AccountingExportData): Promise<Buffer>;
}

/** `YYYY-MM-DD` → its parts, for providers' own date formats. */
export function dateKeyParts(key: string): { y: string; m: string; d: string } {
  const [y = '0000', m = '01', d = '01'] = key.split('-');
  return { y, m, d };
}
