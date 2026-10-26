import { EXPENSE_STATUSES } from '@ocopus/domain';
import {
  expenseAccount,
  expenseMethodAccount,
  templateAccount,
} from '../chart-of-accounts';
import { Prisma } from '@prisma/client';
import { buildLines, dec, type DesiredEntry } from '../journal-math';

/**
 * RX-28: an expense in the books (approved or paid, on the receipt's
 * calendar date, as the accounting exports count it):
 *
 *   Dr <category> head   amount − tax (all of it when not GST-registered)
 *   Dr Input GST         tax, only for a GST-registered business (unsplit:
 *                        the expense form has no CGST/SGST; RX-29 splits
 *                        purchase bills)
 *   Cr Expenses payable  amount, while approved but not paid
 *   Cr Cash / Bank / …   amount, once paid (the expense's payment method)
 *
 * Approved → paid reverses the payable entry and posts the paid one.
 * `amount` is what is paid, tax included; a tax above it is capped at it.
 * Pending, rejected or deleted = no entry (a posted one is reversed).
 */
export interface ExpenseSnapshot {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
  title: string;
  amount: unknown;
  taxAmount: unknown;
  currency: string;
  expenseDate: Date;
  paymentMethod: string;
  status: string;
  /** GST on, regime `gst_india`: the tax is input credit, else part of the cost. */
  gstRegistered: boolean;
}

const COUNTED: ReadonlySet<string> = new Set([
  EXPENSE_STATUSES.APPROVED,
  EXPENSE_STATUSES.PAID,
]);

export function projectExpense(e: ExpenseSnapshot | null): DesiredEntry[] {
  if (!e || !COUNTED.has(e.status)) return [];
  const amount = dec(e.amount);
  if (!amount.isPositive()) return [];
  const tax = e.gstRegistered
    ? Prisma.Decimal.min(amount, Prisma.Decimal.max(0, dec(e.taxAmount)))
    : dec(0);
  const paid = e.status === EXPENSE_STATUSES.PAID;
  const title = (e.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return [
    {
      sourceType: 'expense',
      sourceId: e.id,
      currency: e.currency,
      // A @db.Date column: its UTC calendar date is the receipt's date.
      documentDate: e.expenseDate.toISOString().slice(0, 10),
      narration: title ? `Expense: ${title}` : 'Expense',
      lines: buildLines([
        {
          account: expenseAccount(e.categoryId, e.categoryName),
          amount: amount.minus(tax),
        },
        { account: templateAccount('tax.input'), amount: tax },
        {
          account: paid
            ? expenseMethodAccount(e.paymentMethod)
            : templateAccount('expenses_payable'),
          amount: amount.negated(),
        },
      ]),
    },
  ];
}
