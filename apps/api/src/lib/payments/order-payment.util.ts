import { Prisma } from '@prisma/client';

/**
 * Shared money-path helpers for anything that applies money to an order.
 * Pure functions over a Prisma transaction client — no Nest providers here.
 */

/** Payment statuses that represent money actually held (net of refunds). */
export { SETTLED_PAYMENT_STATUSES } from '@ocopus/domain';

/** Round to 2 dp to keep Decimal(10,2) arithmetic free of float dust. */
export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * The currency an order is charged and settled in (CH-1b): the one stamped
 * on the order at checkout (the business's currency then; the column is
 * NOT NULL, default INR). Starting a payment and settling it both read it
 * through here, so a charge can never be created in a currency settlement
 * would then refuse as a mismatch. Never a client's currency.
 */
export function orderCurrency(currency: string | null | undefined): string {
  return currency || 'INR';
}

/**
 * Σ of money amounts in exact decimal arithmetic, rounded half-up to the
 * paisa (CH-1b). A float `reduce` can land a hair off the paisa
 * (0.1 + 0.2), so a rule comparing the raw sum (a minimum order) and one
 * comparing its rounded copy could disagree on the same cart. Negative
 * amounts subtract (a coupon off the items).
 */
export function sumMoney(values: readonly number[]): number {
  const total = values.reduce<Prisma.Decimal>(
    (sum, v) => sum.plus(new Prisma.Decimal(String(Number(v) || 0))),
    new Prisma.Decimal(0),
  );
  return total.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
}

type RawQueryClient = Pick<Prisma.TransactionClient, '$queryRawUnsafe'>;

/**
 * Take a row lock on the order (`SELECT … FOR UPDATE`) for the rest of the
 * transaction. Every path that moves an order's balance must call this first
 * and then re-read the order inside the same transaction, so two concurrent
 * payments can't both apply against the same stale balance.
 *
 * Returns false when the order doesn't exist for this tenant (or is deleted).
 */
export async function lockOrderForPayment(
  tx: RawQueryClient,
  orderId: string,
  businessId: string,
): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id" FROM "orders" WHERE "id" = $1 AND "business_id" = $2 AND "deleted_at" IS NULL FOR UPDATE`,
    orderId,
    businessId,
  );
  return Array.isArray(rows) && rows.length > 0;
}

// ---- Customer self-reported payments ---------------------------------------

/**
 * A customer's self-reported payment (order-tracking page) is a `pending`
 * Payment row carrying this idempotency key. The key is unique per restaurant,
 * so there is at most one open self-report per order.
 */
export function selfReportIdempotencyKey(orderId: string): string {
  return `self-report:${orderId}`;
}

/**
 * The key a self-report is moved to when it is rejected or superseded, which
 * frees the live key so the customer can report again. Unique per call.
 */
export function closedSelfReportIdempotencyKey(orderId: string): string {
  const nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `self-report:${orderId}:closed:${nonce}`;
}

type PaymentUpdateClient = {
  payment: Pick<Prisma.TransactionClient['payment'], 'updateMany'>;
};

/**
 * Cancel the order's open self-report, if any. Call inside the transaction
 * that fully settles the order by another route (gateway, staff payment), so
 * a stale "I paid" report can't later be confirmed on top of a paid order.
 */
export function supersedePendingSelfReport(
  tx: PaymentUpdateClient,
  businessId: string,
  orderId: string,
): Promise<{ count: number }> {
  return tx.payment.updateMany({
    where: {
      businessId,
      orderId,
      idempotencyKey: selfReportIdempotencyKey(orderId),
      status: 'pending',
    },
    data: {
      status: 'cancelled',
      idempotencyKey: closedSelfReportIdempotencyKey(orderId),
      settlementInfo: {
        closedReason: 'superseded',
        closedAt: new Date().toISOString(),
      },
    },
  });
}
