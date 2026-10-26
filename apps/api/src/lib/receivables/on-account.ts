import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { canSeeReceivables, receivableDueDate } from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { dec, type Decimal } from 'src/lib/inventory';
import { availableCredit, receivableSummary } from './receivable-core';
import {
  loadReceiptTotals,
  loadReceivableInvoices,
  NO_RECEIPTS,
} from './receivable-reads';

/**
 * RX-31: the `on_account` tender's check, inside the payment's transaction
 * after the order's row lock (every money writer locks the order first):
 *
 *  1. the bill has a customer (the receivable is theirs);
 *  2. the customer's row is locked `FOR UPDATE`: every on-account charge and
 *     every receipt of that customer serialises here, so two tills can't both
 *     spend the same room under the limit;
 *  3. the customer is active and has a credit limit;
 *  4. their receivable (read on the locked row) + this amount ≤ the limit;
 *  5. the bill's due date: today + the customer's credit days (only when the
 *     bill has none yet: a second on-account tender keeps the first).
 *
 * Nothing here moves money, writes a drawer row or reads a client figure.
 */

type Tx = Prisma.TransactionClient;

export interface OnAccountCharge {
  businessId: string;
  orderId: string;
  customerId: string | null;
  amount: number;
  /** The order's due date already stamped (a second on-account tender). */
  existingDueDate: Date | null;
  /** The business's IANA zone (dates the due date). */
  timeZone: string;
  /** The business currency (the account is kept in it). */
  currency: string;
  /** The acting staff's role: only MANAGER+ / ACCOUNTANT see the room left. */
  role?: string | null;
}

export interface OnAccountOutcome {
  /** Set on the order when it has none (`YYYY-MM-DD` at UTC midnight). */
  dueDate: Date | null;
  /** The customer's receivable after this charge. */
  balanceAfter: Decimal;
}

export function onAccountCustomerRequired() {
  return new UnprocessableEntityException({
    code: 'ON_ACCOUNT_CUSTOMER_REQUIRED',
    message: 'Add the customer to this bill to put it on their account.',
  });
}

export function onAccountOfflineRefused() {
  return new UnprocessableEntityException({
    code: 'ON_ACCOUNT_OFFLINE_NOT_ALLOWED',
    message:
      'Putting a bill on account needs a connection. Take another payment, or try again once this device is online.',
  });
}

/** An `on_account` tender carries no tip, cash handed over or split share. */
export function assertOnAccountTenderShape(t: {
  tipAmount?: number | null;
  cashReceived?: number | null;
  split?: unknown;
}): void {
  if ((t.tipAmount ?? 0) > 0 || (t.cashReceived ?? 0) > 0 || t.split) {
    throw new BadRequestException({
      code: 'ON_ACCOUNT_TENDER_INVALID',
      message: 'Putting a bill on account carries no tip, cash or split share.',
    });
  }
}

/** The customer's receivable (charged − refunded − received), any client. */
export async function customerReceivableBalance(
  db: Tx,
  businessId: string,
  customerId: string,
  timeZone: string,
  currency: string,
  today: string,
): Promise<Decimal> {
  const [invoices, receipts] = await Promise.all([
    loadReceivableInvoices(db, businessId, [customerId], timeZone, currency),
    loadReceiptTotals(db, businessId, [customerId], currency),
  ]);
  return receivableSummary({
    invoices: invoices.get(customerId) ?? [],
    ...(receipts.get(customerId) ?? NO_RECEIPTS),
    today,
  }).balance;
}

/** Lock the customer row and read their credit terms (null = not on this business). */
export async function lockCustomerForCredit(
  tx: Tx,
  businessId: string,
  customerId: string,
): Promise<{
  id: string;
  status: string;
  credit_limit: Prisma.Decimal | null;
  credit_days: number;
} | null> {
  const [row] = await tx.$queryRaw<
    Array<{
      id: string;
      status: string;
      credit_limit: Prisma.Decimal | null;
      credit_days: number;
    }>
  >(Prisma.sql`
    SELECT id, status, credit_limit, credit_days FROM customers
     WHERE business_id = ${businessId} AND id = ${customerId}
       FOR UPDATE`);
  return row ?? null;
}

export async function chargeOnAccountTx(
  tx: Tx,
  c: OnAccountCharge,
): Promise<OnAccountOutcome> {
  if (!c.customerId) throw onAccountCustomerRequired();
  const customer = await lockCustomerForCredit(tx, c.businessId, c.customerId);
  if (!customer) throw onAccountCustomerRequired();
  const limit =
    customer.credit_limit === null ? null : dec(customer.credit_limit);
  if (customer.status !== 'active' || limit === null || !limit.gt(0)) {
    throw new UnprocessableEntityException({
      code: 'ON_ACCOUNT_NOT_ENABLED',
      message:
        'This customer has no credit set up. A manager can set a credit limit on their page.',
    });
  }
  const today = formatDateOnlyInTz(new Date(), c.timeZone);
  const balance = await customerReceivableBalance(
    tx,
    c.businessId,
    c.customerId,
    c.timeZone,
    c.currency,
    today,
  );
  const amount = dec(String(c.amount)).toDecimalPlaces(2);
  const after = balance.add(amount);
  if (after.gt(limit)) {
    const available = availableCredit(limit, balance);
    throw new ConflictException({
      code: 'ON_ACCOUNT_LIMIT_EXCEEDED',
      message: canSeeReceivables(c.role)
        ? `This is more than the customer's credit left (${available.toFixed(2)}). Take part of it another way.`
        : "This is more than the customer's credit allows. Take part of it another way, or ask a manager.",
      details: canSeeReceivables(c.role)
        ? { available: available.toFixed(2) }
        : {},
    });
  }
  const dueDate = c.existingDueDate
    ? null
    : new Date(
        `${receivableDueDate(today, customer.credit_days)}T00:00:00.000Z`,
      );
  return { dueDate, balanceAfter: after };
}
