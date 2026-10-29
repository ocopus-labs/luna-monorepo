import type { BusinessId } from '@ocopus/domain';
import {
  BadRequestException,
  ConflictException,
  type Logger,
} from '@nestjs/common';
import { SELF_REPORT_PAYMENT_METHODS } from '@ocopus/domain';
import { generatePaymentNumber } from 'src/lib/common';
import {
  closedSelfReportIdempotencyKey,
  fromCurrencyMinorUnits,
  selfReportIdempotencyKey,
  toCurrencyMinorUnits,
} from 'src/lib/payments';
import type { PrismaService } from 'src/modules/prisma';
import { assertGuestPayableStatus } from './guest-payment-start';

/**
 * A guest's "I've paid" report on an online order (CH-2: the steps of
 * `CustomerOrderService.createCustomerPayment`). Nothing here is verified,
 * so a report is a `pending` Payment row for staff to confirm or reject; it
 * never settles the order. One open report per order, on a deterministic
 * idempotency key.
 */

/**
 * Methods a customer may self-report: UPI and bank transfer only (Q5). Cash is
 * paid at the counter and recorded by staff; cards and wallets always go
 * through a gateway. "bank_transfer" is stored as the order payment method
 * `net_banking`, which is what POS calls it.
 */
const SELF_REPORT_METHODS: readonly string[] = SELF_REPORT_PAYMENT_METHODS;
const SELF_REPORT_ALIASES: Readonly<Record<string, string>> = {
  bank_transfer: 'net_banking',
};

/** The order fields a self-report reads. */
export interface SelfReportOrder {
  id: string;
  businessId: BusinessId;
  orderNumber: string;
  orderSource: string | null;
  paymentStatus: string;
  status: string;
  balanceDue: unknown;
  currency: string;
}

/**
 * BE-QR-03: a table-QR order is paid at the end; staff record that payment,
 * so the guest's "I've paid" claim isn't offered there. Reports already open
 * on QR orders stay confirmable by staff. OFF-05a: a till order's link
 * (printed on a provisional bill) is for the invoice; it's paid at the
 * counter.
 */
export function assertSelfReportOffered(order: {
  orderSource: string | null;
}): void {
  if (order.orderSource === 'customer_qr' || order.orderSource === 'pos') {
    throw new ConflictException({
      code: 'SELF_REPORT_NOT_AVAILABLE',
      message:
        'Pay by UPI or at the counter. The restaurant marks your bill paid.',
    });
  }
}

/** The stored method for what the guest picked (400 for anything else). */
export function selfReportMethodOf(picked: string): string {
  const raw = String(picked || '').toLowerCase();
  const method = SELF_REPORT_ALIASES[raw] ?? raw;
  if (!SELF_REPORT_METHODS.includes(method)) {
    throw new BadRequestException(
      'Payment method must be UPI or bank transfer',
    );
  }
  return method;
}

/**
 * A settled or cancelled order takes no report (400). CH-2b: settled is the
 * shared guest rule (`assertGuestPayableStatus`), so a `partially_refunded`
 * or `refunded` order is refused too (only `paid` was).
 */
function assertOrderOpenForReport(order: SelfReportOrder): void {
  assertGuestPayableStatus(order);
  if (order.status === 'cancelled') {
    throw new BadRequestException('Order has been cancelled');
  }
}

/**
 * CH-2b: how far the guest's typed amount may be from the balance due, in
 * the currency's smallest unit. It is rounding slack (a guest types ₹450 for
 * ₹449.60), never extra money: the report records the server balance. 100
 * minor units in every currency, so the slack is the same size of coin
 * everywhere: ₹1.00 for INR (as before), $1.00, ¥100 (no minor unit: one
 * yen was no slack), KWD 0.100 (one whole dinar was ~₹270 of slack).
 */
export const SELF_REPORT_TOLERANCE_MINOR = 100;

/** The self-report rounding slack in major units of `currency`. */
export function selfReportTolerance(
  currency: string | null | undefined,
): number {
  return fromCurrencyMinorUnits(SELF_REPORT_TOLERANCE_MINOR, currency);
}

/**
 * Whether the guest's amount is within the rounding slack of the balance,
 * compared in whole minor units so float dust never decides it.
 */
function withinSelfReportTolerance(
  clientAmount: number,
  balanceDue: number,
  currency: string | null | undefined,
): boolean {
  const client = toCurrencyMinorUnits(clientAmount, currency);
  const due = toCurrencyMinorUnits(balanceDue, currency);
  return (
    Number.isFinite(clientAmount) &&
    Math.abs(client - due) <= SELF_REPORT_TOLERANCE_MINOR
  );
}

/**
 * What the report records: the order's balance due now (a partly paid order
 * owes less than its total), never the client's figure. The order must be
 * open with money due, and the typed amount within the rounding slack of it
 * (`SELF_REPORT_TOLERANCE_MINOR`: ₹1 for INR).
 */
export function selfReportAmountDue(
  order: SelfReportOrder,
  clientAmount: number,
  logger: Pick<Logger, 'warn'>,
): number {
  assertOrderOpenForReport(order);
  const balanceDue = Number(order.balanceDue);
  if (!(balanceDue > 0)) {
    throw new BadRequestException('Nothing is due on this order');
  }
  if (!withinSelfReportTolerance(clientAmount, balanceDue, order.currency)) {
    logger.warn(
      `Payment amount mismatch for order ${order.orderNumber}: submitted=${clientAmount}, expected=${balanceDue} ${order.currency}`,
    );
    throw new BadRequestException(
      'Payment amount does not match the amount due',
    );
  }
  return balanceDue;
}

/** The report's own fields (written on create and on an in-place update). */
export interface SelfReportFields {
  method: string;
  gatewayTransactionId: string | null;
  amount: number;
}

type SelfReportDb = Pick<PrismaService, 'payment'>;

/** The row holding the order's live key; soft-deleted rows hold it too. */
interface KeyHolder {
  id: string;
  status: string;
  deletedAt: Date | null;
}

/** One self-report write: the order, its token and what is reported. */
export interface SelfReportWrite {
  order: SelfReportOrder;
  trackingToken: string;
  fields: SelfReportFields;
}

/** An open report is updated in place (409 when staff processed it meanwhile). */
async function updateOpenReport(
  db: SelfReportDb,
  w: SelfReportWrite,
  holderId: string,
) {
  const { businessId } = w.order;
  const updated = await db.payment.updateMany({
    where: { id: holderId, businessId, status: 'pending', deletedAt: null },
    data: w.fields,
  });
  if (updated.count !== 1) {
    throw new ConflictException(
      'Your payment report was just processed. Refresh to see the latest status.',
    );
  }
  return db.payment.findFirst({ where: { id: holderId, businessId } });
}

/** Soft-deleted by staff: move it off the live key so a fresh report fits. */
async function freeDeletedHolder(
  db: SelfReportDb,
  order: SelfReportOrder,
  holderId: string,
): Promise<null> {
  await db.payment.updateMany({
    where: { id: holderId, businessId: order.businessId },
    data: { idempotencyKey: closedSelfReportIdempotencyKey(order.id) },
  });
  return null;
}

/**
 * The holder of the live key: an open report is updated in place; a settled
 * one (confirmed, or otherwise settled) can't be edited by the guest (400);
 * a soft-deleted one moves to the closed key and null is returned so a fresh
 * report is created.
 */
async function reuseOrFreeHolder(
  db: SelfReportDb,
  w: SelfReportWrite,
  holder: KeyHolder,
) {
  if (holder.deletedAt !== null) {
    return freeDeletedHolder(db, w.order, holder.id);
  }
  if (holder.status !== 'pending') {
    throw new BadRequestException(
      'A payment for this order has already been recorded',
    );
  }
  return updateOpenReport(db, w, holder.id);
}

/** Includes soft-deleted rows: a deleted report still holds the unique key. */
function findKeyHolder(db: SelfReportDb, order: SelfReportOrder) {
  return db.payment.findFirst({
    where: {
      businessId: order.businessId,
      orderId: order.id,
      idempotencyKey: selfReportIdempotencyKey(order.id),
    },
  });
}

function createReport(db: SelfReportDb, w: SelfReportWrite) {
  const { order } = w;
  return db.payment.create({
    data: {
      businessId: order.businessId,
      orderId: order.id,
      orderNumber: order.orderNumber,
      paymentNumber: generatePaymentNumber(),
      currency: order.currency,
      ...w.fields,
      status: 'pending',
      idempotencyKey: selfReportIdempotencyKey(order.id),
      customerInfo: {
        // Online orders only now (BE-QR-03); was always 'customer_qr'.
        source: order.orderSource ?? 'online',
        selfReported: true,
        trackingToken: w.trackingToken,
      },
      taxDetails: {},
      processedBy: null,
      processedAt: null,
    },
  });
}

/** A concurrent duplicate submission lost the unique race: reuse the winner. */
async function afterLostCreateRace(
  db: SelfReportDb,
  w: SelfReportWrite,
  error: unknown,
) {
  if ((error as { code?: string })?.code !== 'P2002') throw error;
  const raced = await findKeyHolder(db, w.order);
  if (!raced) throw error;
  const payment = await reuseOrFreeHolder(db, w, raced);
  if (!payment) {
    throw new ConflictException('Please try submitting your payment again.');
  }
  return payment;
}

/**
 * Record the report on the order's live key: reuse or free its holder, else
 * create it; a lost create race reuses the winner.
 */
export async function recordSelfReport(db: SelfReportDb, w: SelfReportWrite) {
  const holder = await findKeyHolder(db, w.order);
  const reused = holder ? await reuseOrFreeHolder(db, w, holder) : null;
  if (reused) return reused;
  try {
    return await createReport(db, w);
  } catch (error) {
    return afterLostCreateRace(db, w, error);
  }
}
