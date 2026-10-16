import type { Prisma } from '@prisma/client';
import { markOrderSalesDays } from 'src/lib/reporting/rollup';
import { INVOICED_PAYMENT_STATUSES } from '@ocopus/domain';
import { roundMoney } from './order-payment.util';

/**
 * The one place an order's balance and payment status are derived from the
 * payments on it. Every writer that changes what an order costs (items,
 * discount, split, merge) or what was paid towards it (payments, refunds,
 * deletes) re-derives through here, under the order row lock, instead of
 * carrying `amountPaid = total − balanceDue` forward from a stale read.
 *
 * Product rule: a refund never re-opens a balance. What the customer owes is
 * `total − gross`, where gross is what was paid towards the order before
 * refunds. Refunds are split three ways:
 *
 *  1. against a gateway surplus flagged on the payment
 *     (`settlementInfo.excessAmount`) — that money was never applied;
 *  2. against an order-level overpayment — the order total dropped below what
 *     was paid (items voided after payment). Recorded on the refund entry as
 *     `overpaymentAmount`; it *does* reduce gross, so adding items back later
 *     bills them again;
 *  3. everything else ("goodwill" / partial refunds of a settled bill). These
 *     reduce money held (net) but not gross, so the balance stays closed and
 *     the order reads `partially_refunded` / `refunded`.
 *
 * `net` (gross − goodwill refunds) is the money actually held: the figure for
 * revenue and for "how much do we owe back".
 */

/** Amounts closer than this are equal (Decimal(10,2) plus float dust). */
export const MONEY_EPSILON = 0.005;

// Payment/order-payment status vocabularies live in @ocopus/domain.
import {
  RECEIVED_PAYMENT_STATUSES,
  type OrderPaymentStatus,
} from '@ocopus/domain';
export { RECEIVED_PAYMENT_STATUSES, type OrderPaymentStatus };

export interface PaymentLike {
  status: string;
  amount: unknown;
  refunds?: unknown;
  settlementInfo?: unknown;
  deletedAt?: Date | string | null;
  /**
   * OFF-06 (brief §8.2): `disputed` = a UPI payment a manager marked not
   * received. It holds nothing towards the order (the balance is a
   * receivable again); `unverified` still counts.
   */
  verification?: string | null;
}

interface RefundEntryLike {
  amount: unknown;
  overpaymentAmount?: unknown;
}

const refundEntries = (payment: PaymentLike): RefundEntryLike[] =>
  (payment.refunds as RefundEntryLike[] | null) ?? [];

/** Total refunded out of a payment (its `refunds[]` entries). */
export function refundedOn(payment: PaymentLike): number {
  return roundMoney(
    refundEntries(payment).reduce((s, r) => s + Number(r.amount ?? 0), 0),
  );
}

export interface PaymentBreakdown {
  /** Paid towards the order, before refunds (surplus excluded). */
  applied: number;
  /** Refunds that returned an order-level overpayment. */
  overpaymentRefunded: number;
  /** Refunds of money for a bill the customer still owes nothing on. */
  goodwillRefunded: number;
  /** Money this payment still holds towards the order. */
  held: number;
}

export function paymentBreakdown(payment: PaymentLike): PaymentBreakdown {
  const zero = {
    applied: 0,
    overpaymentRefunded: 0,
    goodwillRefunded: 0,
    held: 0,
  };
  if (payment.deletedAt) return zero;
  if (
    !(RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(payment.status)
  )
    return zero;
  if (payment.verification === 'disputed') return zero;

  const amount = Number(payment.amount);
  const info = (payment.settlementInfo ?? null) as Record<
    string,
    unknown
  > | null;
  const surplus = Math.max(0, Number(info?.excessAmount ?? 0));
  const refunded = refundedOn(payment);
  const againstSurplus = Math.min(refunded, surplus);
  const overpayment = Math.min(
    roundMoney(
      refundEntries(payment).reduce(
        (s, r) => s + Math.max(0, Number(r.overpaymentAmount ?? 0)),
        0,
      ),
    ),
    Math.max(0, refunded - againstSurplus),
  );
  const applied = roundMoney(Math.max(0, amount - surplus));
  const goodwill = roundMoney(
    Math.max(0, refunded - againstSurplus - overpayment),
  );
  return {
    applied: roundMoney(Math.max(0, applied - overpayment)),
    overpaymentRefunded: roundMoney(overpayment),
    goodwillRefunded: goodwill,
    held: roundMoney(Math.max(0, applied - overpayment - goodwill)),
  };
}

/** Money this payment holds towards the order (net of every refund). */
export function heldTowardsOrder(payment: PaymentLike): number {
  return paymentBreakdown(payment).held;
}

/** Net money held towards the order across these payments. */
export function netSettled(payments: PaymentLike[]): number {
  return roundMoney(payments.reduce((s, p) => s + heldTowardsOrder(p), 0));
}

/** What was paid towards the order before goodwill refunds. */
export function grossSettled(payments: PaymentLike[]): number {
  return roundMoney(
    payments.reduce((s, p) => s + paymentBreakdown(p).applied, 0),
  );
}

export interface OrderPaymentState {
  total: number;
  /** Paid towards the order before goodwill refunds. Drives the balance. */
  grossPaid: number;
  /** Money held now (gross − goodwill refunds). */
  netPaid: number;
  /** Goodwill/partial refunds on a settled bill. */
  refunded: number;
  balanceDue: number;
  paymentStatus: OrderPaymentStatus;
  /** Held beyond the order total: owed back to the customer. */
  excess: number;
}

/** Pure derivation, shared by the writer below and by read paths/tests. */
export function deriveOrderPaymentState(
  total: number,
  payments: PaymentLike[],
): OrderPaymentState {
  const orderTotal = roundMoney(Math.max(0, Number(total) || 0));
  let grossPaid = 0;
  let refunded = 0;
  for (const p of payments) {
    const b = paymentBreakdown(p);
    grossPaid += b.applied;
    refunded += b.goodwillRefunded;
  }
  grossPaid = roundMoney(grossPaid);
  refunded = roundMoney(refunded);
  const netPaid = roundMoney(Math.max(0, grossPaid - refunded));

  const balance = roundMoney(orderTotal - grossPaid);
  const balanceDue = balance > MONEY_EPSILON ? balance : 0;
  const over = roundMoney(netPaid - orderTotal);
  const excess = over > MONEY_EPSILON ? over : 0;

  let paymentStatus: OrderPaymentStatus;
  if (balanceDue === 0) {
    if (refunded > MONEY_EPSILON && refunded + MONEY_EPSILON >= grossPaid)
      paymentStatus = 'refunded';
    else if (refunded > MONEY_EPSILON) paymentStatus = 'partially_refunded';
    else paymentStatus = 'paid';
  } else if (grossPaid > MONEY_EPSILON) {
    paymentStatus = 'partial';
  } else if (
    // OFF-06 (§8.2): a UPI payment marked not received leaves a receivable
    // on a bill that was settled: `partial`, never back to "not paid yet".
    payments.some(
      (p) =>
        !p.deletedAt &&
        p.verification === 'disputed' &&
        (RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(p.status),
    )
  ) {
    paymentStatus = 'partial';
  } else {
    paymentStatus = 'pending';
  }

  return {
    total: orderTotal,
    grossPaid,
    netPaid,
    refunded,
    balanceDue,
    paymentStatus,
    excess,
  };
}

/**
 * Split a new refund of `amount` on `payment` into the part that returns an
 * order-level overpayment (reduces gross) and the rest. The gateway surplus
 * flagged on the payment is consumed first (it was never applied), then the
 * order's current overpayment `orderExcess`.
 */
export function overpaymentPortionOfRefund(
  payment: PaymentLike,
  amount: number,
  orderExcess: number,
): number {
  const info = (payment.settlementInfo ?? null) as Record<
    string,
    unknown
  > | null;
  const surplus = Math.max(0, Number(info?.excessAmount ?? 0));
  const surplusLeft = Math.max(0, surplus - refundedOn(payment));
  const afterSurplus = Math.max(0, amount - surplusLeft);
  return roundMoney(Math.min(afterSurplus, Math.max(0, orderExcess)));
}

type RecomputeClient = {
  payment: Pick<Prisma.TransactionClient['payment'], 'findMany'>;
  order: Pick<Prisma.TransactionClient['order'], 'updateMany'>;
};

/** Load the order's live payments (tenant-scoped) inside the transaction. */
export function loadOrderPayments(
  tx: Pick<RecomputeClient, 'payment'>,
  order: { id: string; restaurantId: string },
) {
  return tx.payment.findMany({
    where: {
      restaurantId: order.restaurantId,
      orderId: order.id,
      deletedAt: null,
    },
  });
}

/**
 * Re-derive and write `balanceDue` / `paymentStatus` for an order from the
 * payments on it. Call inside the transaction, after `lockOrderForPayment`,
 * and after writing the order's new pricing — pass that pricing here.
 *
 * A zero-total order with nothing paid is `paid` (nothing to collect). An
 * order whose total dropped below what is held comes back with `excess > 0`;
 * the caller must surface that as a refund owed rather than clamp it away.
 */
export async function recomputeOrderPaymentState(
  tx: RecomputeClient,
  order: {
    id: string;
    restaurantId: string;
    pricing: unknown;
    invoicedAt?: Date | null;
  },
  /**
   * Other columns to write in the same update (new items, pricing, audit
   * trail…). Receives the derived state so the caller can, e.g., record a
   * refund-due entry in the audit trail.
   */
  extraData?: (state: OrderPaymentState) => Record<string, unknown>,
): Promise<OrderPaymentState> {
  const payments = await loadOrderPayments(tx, order);
  const total = Number(
    (order.pricing as { total?: unknown } | null)?.total ?? 0,
  );
  const state = deriveOrderPaymentState(total, payments);
  // A row read in full says whether it was invoiced already.
  const invoiced =
    'invoicedAt' in order ? invoicedAtStamp(state.paymentStatus, order) : {};
  // OFF-05a: an offline payment received before the invoice dates the supply.
  const supplied = invoiced.invoicedAt
    ? supplyTimeFrom(payments, invoiced.invoicedAt)
    : null;
  await tx.order.updateMany({
    where: { id: order.id, restaurantId: order.restaurantId },
    data: {
      ...(extraData ? extraData(state) : {}),
      balanceDue: state.balanceDue,
      paymentStatus: state.paymentStatus,
      ...invoiced,
      ...(supplied && { suppliedAt: supplied }),
    },
  });
  // A partial read (no `invoicedAt`): stamp only an order never invoiced.
  if (
    !('invoicedAt' in order) &&
    (INVOICED_PAYMENT_STATUSES as readonly string[]).includes(
      state.paymentStatus,
    )
  ) {
    await tx.order.updateMany({
      where: {
        id: order.id,
        restaurantId: order.restaurantId,
        invoicedAt: null,
      },
      data: (() => {
        const invoicedAt = new Date();
        const supplied = supplyTimeFrom(payments, invoicedAt);
        return { invoicedAt, ...(supplied && { suppliedAt: supplied }) };
      })(),
    });
  }
  // The rollup (BE-ANA-10): this order's sales days may have moved (an
  // invoice, a refund, a re-price, a deleted payment). Same transaction,
  // under a savepoint: it never fails the payment.
  await markOrderSalesDays(tx, order.restaurantId, [order.id]);
  return state;
}

/**
 * OFF-05a (offline-write-brief §18.2a item 2): the time of supply of an order
 * invoiced at `invoicedAt`, when it is earlier. CGST s.13(2)(a): the earlier
 * of the invoice date and the date the payment was received. A payment a
 * device took offline was received at its capture time (`clientCapturedAt`),
 * so the earliest such received payment before the invoice dates the supply.
 * Null when the supply is the invoice date (no offline payment, or none
 * earlier): every online sale.
 */
export function supplyTimeFrom(
  payments: ReadonlyArray<{
    status: string;
    clientCapturedAt?: Date | null;
    deletedAt?: Date | null;
    verification?: string | null;
  }>,
  invoicedAt: Date,
): Date | null {
  let earliest: Date | null = null;
  for (const p of payments) {
    if (p.deletedAt || !p.clientCapturedAt) continue;
    if (p.verification === 'disputed') continue;
    if (!(RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(p.status))
      continue;
    if (!earliest || p.clientCapturedAt.getTime() < earliest.getTime()) {
      earliest = p.clientCapturedAt;
    }
  }
  return earliest && earliest.getTime() < invoicedAt.getTime()
    ? earliest
    : null;
}

/**
 * Spread into the update that invoices an order (beside `invoicedAtStamp`):
 * `{ suppliedAt }` when the time of supply is earlier than the invoice date
 * (`supplyTimeFrom`), else nothing. Reads the order's live payments with
 * `tx`, so the payment being recorded in the same transaction counts.
 */
export async function supplyTimeStamp(
  tx: Pick<RecomputeClient, 'payment'>,
  order: { id: string; restaurantId: string },
  stamp: { invoicedAt?: Date },
): Promise<{ suppliedAt?: Date }> {
  if (!stamp.invoicedAt) return {};
  const payments = await loadOrderPayments(tx, order);
  const at = supplyTimeFrom(payments, stamp.invoicedAt);
  return at ? { suppliedAt: at } : {};
}

/**
 * The invoice date (D10, BE-FIN-20): the moment an order first becomes fully
 * paid, which is when its invoice number is assigned. Spread into the order
 * update that settles it; an order invoiced before keeps its date (a later
 * refund or re-payment never moves it).
 */
export function invoicedAtStamp(
  paymentStatus: string,
  order: { invoicedAt?: Date | null },
  now: Date = new Date(),
): { invoicedAt?: Date } {
  return (INVOICED_PAYMENT_STATUSES as readonly string[]).includes(
    paymentStatus,
  ) && !order.invoicedAt
    ? { invoicedAt: now }
    : {};
}
