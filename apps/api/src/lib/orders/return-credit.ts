import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * ORD-5: exchanges and return credit (foundations plan §4, retail-plan §2.3).
 *
 * A return settled `exchange_credit` gives no money back. It still issues
 * its GST credit notes (the sale is reversed), but each refund is recorded
 * with method `exchange_credit` and the return's value becomes **return
 * credit** on its `sales_returns` row (`credit_amount`, `credit_balance`).
 * The credit id is the return's id.
 *
 * A new sale spends it with the `return_credit` tender (`returnCreditId`),
 * on `POST …/payments` or an instant sale's `settle.payments[]`:
 *
 *  - **Locked**: the `sales_returns` row is locked `FOR UPDATE` in the
 *    payment's transaction (after the new order's lock; nothing locks them
 *    the other way round), the balance re-read, checked and decremented
 *    there. Two tills spending one credit at once serialise: the second sees
 *    the lowered balance. A CHECK keeps `credit_balance` in
 *    [0, `credit_amount`] as a last line of defence.
 *  - **Partial use leaves a remainder**: a payment may take any amount up to
 *    the balance (and, as every payment, up to the bill's balance due); what
 *    is left stays on the credit for a later sale. Each spend is one
 *    `return_credit_redemptions` row (one per payment), so every unit of
 *    credit is spent once.
 *  - **Tied to the business** (the lock and read are scoped by
 *    `business_id`; another business's id is "not found") and to the
 *    return's currency.
 *  - **Expiry**: none by default (`credit_expires_at` null). A credit with an
 *    expiry is refused after it; setting one is a later settings item.
 *  - **Online only**: credits are held by the server, so a `return_credit`
 *    tender is never captured offline (the sync path rejects it with
 *    `OFFLINE_RETURN_CREDIT_NOT_ALLOWED`).
 *
 * Neither leg is money: `exchange_credit` refunds and `return_credit`
 * payments stay out of the drawer, money received and the payment mix
 * (`NON_MONEY_PAYMENT_METHODS` / `NON_MONEY_REFUND_METHODS`). Sales stay
 * right on their own: the new sale's invoice counts, the return's credit
 * note takes the old sale back, so net sales = new invoice − credit note.
 */

/** The payment method that spends return credit. */
export const RETURN_CREDIT_TENDER = 'return_credit' as const;
/** The refund method of a return given back as credit. */
export const EXCHANGE_CREDIT_METHOD = 'exchange_credit' as const;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A credit as the till sees it. */
export interface ReturnCreditView {
  creditId: string;
  orderId: string;
  currency: string;
  creditAmount: number;
  creditBalance: number;
  expiresAt: Date | null;
  usable: boolean;
}

interface CreditRow {
  id: string;
  order_id: string;
  currency: string;
  credit_amount: unknown;
  credit_balance: unknown;
  credit_expires_at: Date | null;
}

/**
 * The credit row a spend locks, with (CQ-14) its bill's customer read in
 * the same statement: `bill_id` null when the bill can't be read in this
 * business.
 */
interface SpendCreditRow extends CreditRow {
  bill_id: string | null;
  bill_customer_id: string | null;
}

/** Whether a credit can be spent at `now` (has a balance, not expired). */
export function creditUsable(
  row: { creditBalance: number; expiresAt: Date | null },
  now: Date,
): boolean {
  return (
    row.creditBalance > 0.004 &&
    (row.expiresAt === null || row.expiresAt.getTime() > now.getTime())
  );
}

/** 404 for a credit id that isn't a credit of this business. */
export function returnCreditNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'RETURN_CREDIT_NOT_FOUND',
    message: 'No return credit with that id in this business.',
  });
}

/**
 * Check a credit can pay `amount` (pure: the row read under its lock).
 * Throws the refusal a till shows.
 */
export function assertCreditCovers(
  credit: {
    currency: string;
    creditBalance: number;
    expiresAt: Date | null;
  },
  p: { amount: number; currency: string; now: Date },
): void {
  if (credit.currency !== p.currency) {
    throw new UnprocessableEntityException({
      code: 'RETURN_CREDIT_CURRENCY_MISMATCH',
      message: `This credit is in ${credit.currency}; the bill is in ${p.currency}.`,
      details: { creditCurrency: credit.currency, currency: p.currency },
    });
  }
  if (credit.expiresAt && credit.expiresAt.getTime() <= p.now.getTime()) {
    throw new ConflictException({
      code: 'RETURN_CREDIT_EXPIRED',
      message: 'This return credit has expired.',
      details: { expiresAt: credit.expiresAt.toISOString() },
    });
  }
  if (round2(p.amount) > round2(credit.creditBalance) + 0.001) {
    throw new ConflictException({
      code: 'RETURN_CREDIT_INSUFFICIENT',
      message:
        credit.creditBalance > 0.004
          ? `Only ${round2(credit.creditBalance).toFixed(2)} of this credit is left.`
          : 'This return credit has been used up.',
      details: { balance: round2(credit.creditBalance), requested: p.amount },
    });
  }
}

/**
 * CQ-14 (V-4): a credit returned from a customer's bill pays only for that
 * customer's sale: the sale must name the same customer (a sale with no
 * customer is refused too, so a listed credit can't be spent anonymously).
 * Only a credit from a bill with no customer stays a bearer slip.
 */
export function assertCreditCustomer(
  creditCustomerId: string | null | undefined,
  saleCustomerId: string | null | undefined,
): void {
  // A bearer slip: the credit's bill names no customer.
  if (creditCustomerId && creditCustomerId !== saleCustomerId) {
    throw new UnprocessableEntityException({
      code: 'RETURN_CREDIT_OTHER_CUSTOMER',
      message:
        'This return credit belongs to another customer. Attach that customer, or take another payment.',
    });
  }
}

/**
 * A credit pays for a new sale (never the bill it came from:
 * RETURN_CREDIT_SAME_ORDER) of the same customer (`assertCreditCustomer`).
 * `credit` is the locked credit row with its bill's customer (bill read in
 * this business only); `sale` is the sale as the payment read it under its
 * order lock, so its customer can't change under us.
 */
export function assertCreditPaysThisSale(
  credit: Pick<SpendCreditRow, 'order_id' | 'bill_id' | 'bill_customer_id'>,
  sale: { id: string; customerId: string | null | undefined },
): void {
  if (credit.order_id === sale.id) {
    // The credit came from this very bill; it can't pay for itself.
    throw new UnprocessableEntityException({
      code: 'RETURN_CREDIT_SAME_ORDER',
      message:
        'A return credit pays for a new sale, not the bill it came from.',
    });
  }
  // Fail closed: a credit whose bill can't be read is never a bearer slip.
  if (!credit.bill_id) throw returnCreditNotFound();
  assertCreditCustomer(credit.bill_customer_id, sale.customerId ?? null);
}

/** A `return_credit` tender must name its credit, and nothing else may. */
export function assertCreditReference(
  method: string,
  returnCreditId: string | undefined | null,
): void {
  if (method === RETURN_CREDIT_TENDER && !returnCreditId) {
    throw new BadRequestException({
      code: 'RETURN_CREDIT_ID_REQUIRED',
      message: 'Scan or type the return credit to pay with it.',
    });
  }
  if (method !== RETURN_CREDIT_TENDER && returnCreditId) {
    throw new BadRequestException({
      code: 'RETURN_CREDIT_TENDER_INVALID',
      message: 'A return credit id belongs to a return-credit payment.',
    });
  }
}

/**
 * Lock a credit to spend it (scoped by business): only the credit row is
 * locked (`FOR UPDATE OF sr`); its bill's customer rides the same statement
 * (CQ-14, F-15). Not found (or no credit on it) throws.
 */
async function lockCreditForSpendTx(
  tx: Prisma.TransactionClient,
  businessId: string,
  creditId: string,
): Promise<SpendCreditRow> {
  const rows = await tx.$queryRawUnsafe<SpendCreditRow[]>(
    `SELECT sr."id", sr."order_id", sr."currency", sr."credit_amount", sr."credit_balance", sr."credit_expires_at",
            o."id" AS "bill_id", o."customer_id" AS "bill_customer_id"
       FROM "sales_returns" sr
       LEFT JOIN "orders" o ON o."id" = sr."order_id" AND o."business_id" = sr."business_id"
      WHERE sr."id" = $1 AND sr."business_id" = $2 AND sr."credit_balance" IS NOT NULL
      FOR UPDATE OF sr`,
    creditId,
    businessId,
  );
  const row = rows?.[0];
  if (!row) throw returnCreditNotFound();
  return row;
}

/**
 * Spend `amount` of credit `creditId` on a payment, inside the payment's
 * transaction: lock the return row (scoped by business), re-check the
 * balance, decrement it and record the spend. Throws (rolling the payment
 * back) when the credit can't cover it.
 */
export async function redeemReturnCreditTx(
  tx: Prisma.TransactionClient,
  p: {
    businessId: string;
    creditId: string;
    paymentId: string;
    orderId: string;
    /** The sale's customer, read under the payment's order lock. */
    saleCustomerId: string | null;
    amount: number;
    currency: string;
    staffId?: string | null;
    now?: Date;
  },
): Promise<{ balanceAfter: number; returnOrderId: string }> {
  const now = p.now ?? new Date();
  const row = await lockCreditForSpendTx(tx, p.businessId, p.creditId);
  assertCreditPaysThisSale(row, {
    id: p.orderId,
    customerId: p.saleCustomerId,
  });
  const balance = round2(Number(row.credit_balance ?? 0));
  const amount = round2(p.amount);
  assertCreditCovers(
    {
      currency: row.currency,
      creditBalance: balance,
      expiresAt: row.credit_expires_at,
    },
    { amount, currency: p.currency, now },
  );
  const balanceAfter = round2(balance - amount);
  // Conditional on the balance read under the lock: belt and braces.
  const updated = await tx.salesReturn.updateMany({
    where: {
      id: row.id,
      businessId: p.businessId,
      creditBalance: { gte: amount },
    },
    data: { creditBalance: balanceAfter },
  });
  if (updated.count !== 1) {
    throw new ConflictException({
      code: 'RETURN_CREDIT_INSUFFICIENT',
      message: 'This return credit has been used up.',
      details: { balance, requested: amount },
    });
  }
  await tx.returnCreditRedemption.create({
    data: {
      businessId: p.businessId,
      returnId: row.id,
      paymentId: p.paymentId,
      orderId: p.orderId,
      amount,
      balanceAfter,
      createdBy: p.staffId || null,
      createdAt: now,
    },
  });
  return { balanceAfter, returnOrderId: row.order_id };
}

/**
 * QA-F2 (POS-1): the credit number printed on the exchange slip and shown on
 * the sheet: the id's first 8 hex digits, upper case (`E72084D6`). The web's
 * `shortCreditId` makes the same string.
 */
export const SHORT_CREDIT_NUMBER_PATTERN = /^[0-9a-f]{8}$/i;

/**
 * Turn what the cashier typed or scanned into the credit's id, within this
 * business: the full id as it is, or the slip's short number (8 hex digits,
 * any case) resolved to the one credit of this business whose id starts with
 * it. Null when nothing matches. When two of this business's credits share
 * the short number, the one with a balance left wins; 409
 * `RETURN_CREDIT_AMBIGUOUS` only when that doesn't settle it (the full
 * number, or the slip's QR, still works). Read only: a payment always names the full id the
 * lookup returned, and spends it under the credit's lock.
 */
export async function resolveReturnCreditId(
  db: Pick<Prisma.TransactionClient, 'salesReturn'>,
  businessId: string,
  ref: string,
): Promise<string | null> {
  const typed = ref.trim();
  if (!typed) return null;
  if (!SHORT_CREDIT_NUMBER_PATTERN.test(typed)) return typed;
  const rows = await db.salesReturn.findMany({
    where: {
      businessId,
      creditBalance: { not: null },
      // Ids are lower-case UUIDs; the first 8 characters hold no hyphen.
      id: { startsWith: typed.toLowerCase() },
    },
    select: { id: true },
    take: 2,
  });
  if (rows.length > 1) {
    // An old, spent credit sharing the number never hides a live one.
    const live = await db.salesReturn.findMany({
      where: {
        businessId,
        creditBalance: { gt: 0 },
        id: { startsWith: typed.toLowerCase() },
      },
      select: { id: true },
      take: 2,
    });
    if (live.length === 1) return live[0].id;
    throw new ConflictException({
      code: 'RETURN_CREDIT_AMBIGUOUS',
      message:
        'More than one return credit has that number. Scan the slip, or type the full number.',
    });
  }
  return rows[0]?.id ?? null;
}

/** Read a credit for the till (no lock). Null when it isn't one of this business. */
export async function readReturnCredit(
  db: Pick<Prisma.TransactionClient, 'salesReturn'>,
  businessId: string,
  creditRef: string,
  now: Date = new Date(),
): Promise<ReturnCreditView | null> {
  const creditId = await resolveReturnCreditId(db, businessId, creditRef);
  if (!creditId) return null;
  const row = await db.salesReturn.findFirst({
    where: { id: creditId, businessId, creditBalance: { not: null } },
    select: {
      id: true,
      orderId: true,
      currency: true,
      creditAmount: true,
      creditBalance: true,
      creditExpiresAt: true,
    },
  });
  if (!row) return null;
  const view = {
    creditId: row.id,
    orderId: row.orderId,
    currency: row.currency,
    creditAmount: round2(Number(row.creditAmount ?? 0)),
    creditBalance: round2(Number(row.creditBalance ?? 0)),
    expiresAt: row.creditExpiresAt,
  };
  return { ...view, usable: creditUsable(view, now) };
}

/**
 * Give credit back to the credit it came from: an amount refund
 * (`POST payments/:id/refund`, method `return_credit`) of a `return_credit`
 * payment, e.g. an open bill partly paid with credit that the customer walks
 * away from (it can't be cancelled while the payment holds money, and a line
 * return needs a completed bill). Inside the refund's transaction, after the
 * order and payment locks: lock the credit row, add the amount back (never
 * above what the payment spent from it, nor above `credit_amount`).
 */
export async function restoreReturnCreditTx(
  tx: Prisma.TransactionClient,
  p: { businessId: string; paymentId: string; amount: number },
): Promise<{ creditId: string; balanceAfter: number }> {
  const spend = await tx.returnCreditRedemption.findFirst({
    where: { businessId: p.businessId, paymentId: p.paymentId },
    select: { returnId: true, amount: true },
  });
  if (!spend) throw returnCreditNotFound();
  const rows = await tx.$queryRawUnsafe<CreditRow[]>(
    `SELECT "id", "order_id", "currency", "credit_amount", "credit_balance", "credit_expires_at"
       FROM "sales_returns"
      WHERE "id" = $1 AND "business_id" = $2 AND "credit_balance" IS NOT NULL
      FOR UPDATE`,
    spend.returnId,
    p.businessId,
  );
  const row = rows?.[0];
  if (!row) throw returnCreditNotFound();
  const amount = round2(p.amount);
  if (amount > round2(Number(spend.amount)) + 0.001) {
    // The payment can't give back more credit than it spent (the refund's
    // own refundable check already caps it at what the payment holds).
    throw new ConflictException({
      code: 'RETURN_CREDIT_INSUFFICIENT',
      message: 'More than this payment took from the credit.',
      details: { balance: round2(Number(spend.amount)), requested: amount },
    });
  }
  const balanceAfter = round2(Number(row.credit_balance ?? 0) + amount);
  if (balanceAfter > round2(Number(row.credit_amount ?? 0)) + 0.001) {
    // Never silently drop or invent credit: an inconsistent ledger stops here.
    throw new ConflictException({
      code: 'RETURN_CREDIT_INSUFFICIENT',
      message: 'This credit can’t take back more than it was issued with.',
      details: {
        balance: round2(Number(row.credit_balance ?? 0)),
        requested: amount,
      },
    });
  }
  await tx.salesReturn.updateMany({
    where: { id: row.id, businessId: p.businessId },
    data: { creditBalance: balanceAfter },
  });
  return { creditId: row.id, balanceAfter };
}
