import { formatCustomerReceiptNumber } from '@ocopus/domain';
import { templateAccount, type AccountRef } from '../chart-of-accounts';
import { buildLines, dec, paisa, type DesiredEntry } from '../journal-math';

/**
 * RX-31: a customer receipt clears the customer's receivable.
 *
 *   receipt  Dr Cash / UPI / Card / Bank   amount
 *            Cr Debtors (customer)          amount
 *
 * Which invoices it settles is the sub-ledger's business (allocations): the
 * books post the receipt whole, as the payables side does (RX-29 vendor
 * payment). Applying an advance later posts nothing; a voided receipt
 * (RX-31b) wants no entry, so the projector reverses its posting. Ids only: the party is
 * the customer's id, never their name or contact details.
 */

export interface CustomerReceiptSnapshot {
  id: string;
  number: number;
  customerId: string;
  receivedOn: Date;
  method: string;
  amount: unknown;
  currency: string;
  /** RX-31b: a voided receipt wants no entry (its posting is reversed). */
  voidedAt?: Date | null;
}

/** The money head a receipt lands in, by `CUSTOMER_RECEIPT_METHODS`. */
export function receiptMethodAccount(method: string): AccountRef {
  switch (method) {
    case 'cash':
      return templateAccount('cash');
    case 'upi':
      return templateAccount('upi_clearing');
    case 'card':
      return templateAccount('card_clearing');
    case 'bank_transfer':
    case 'cheque':
      return templateAccount('bank');
    default:
      return templateAccount('other_clearing');
  }
}

export function projectCustomerReceipt(
  r: CustomerReceiptSnapshot | null,
  ctx: { currency: string },
): DesiredEntry[] {
  if (!r || r.voidedAt) return [];
  // A customer's Debtors balance is kept in the business currency (their
  // invoices are in it): another currency refuses to post and backs off.
  if (r.currency && r.currency !== ctx.currency) {
    throw new Error(
      `LEDGER_CURRENCY_MISMATCH: customer receipt ${r.id} is ${r.currency}, the business books in ${ctx.currency}`,
    );
  }
  const amount = paisa(dec(r.amount));
  if (!amount.isPositive()) return [];
  return [
    {
      sourceType: 'customer_receipt',
      sourceId: r.id,
      currency: r.currency,
      documentDate: r.receivedOn.toISOString().slice(0, 10),
      narration: `Customer receipt ${formatCustomerReceiptNumber(r.number)}`,
      lines: buildLines([
        { account: receiptMethodAccount(r.method), amount },
        {
          account: templateAccount('debtors'),
          amount: amount.negated(),
          partyType: 'customer',
          partyId: r.customerId,
        },
      ]),
    },
  ];
}
