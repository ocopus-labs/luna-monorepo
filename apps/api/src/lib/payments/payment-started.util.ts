import { randomUUID } from 'node:crypto';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { lockOrderForPayment } from './order-payment.util';
import { isPayableOrderPaymentStatus } from './payable-status.util';

/**
 * A customer-started gateway payment on a public order (online checkout or the
 * tracker's Pay now), recorded on the order under its row lock.
 *
 * Online payments create no `PendingGatewayAttempt` (that guard is POS's), so
 * without this a customer could cancel, or the unpaid-order sweep could
 * expire, an order whose Stripe 3DS step or Dodo checkout is still open, and
 * the capture would then land on a cancelled order (money-path review B1).
 * Razorpay is not listed: settlement never captures an authorised Razorpay
 * payment on a cancelled order, and Razorpay releases the authorisation.
 */
export const PAYMENT_IN_FLIGHT_MINUTES = 30;

export type StartedGateway = 'stripe' | 'razorpay' | 'dodo';

/** Gateways whose capture can land after a cancel. */
const CAPTURE_AFTER_CANCEL: readonly StartedGateway[] = ['stripe', 'dodo'];

interface PaymentStartedMarks {
  paymentStartedAt?: unknown;
  paymentStartedVia?: unknown;
  /** CH-2b: which start wrote the marks (compare-and-clear identity). */
  paymentStartId?: unknown;
}

const MARK_KEYS = [
  'paymentStartedAt',
  'paymentStartedVia',
  'paymentStartId',
] as const;

/**
 * Whether a payment the customer started may still capture: Stripe or Dodo,
 * started within the last `PAYMENT_IN_FLIGHT_MINUTES`.
 */
export function gatewayPaymentInFlight(
  timestamps: unknown,
  now: Date = new Date(),
): boolean {
  const marks = (timestamps ?? {}) as PaymentStartedMarks;
  if (
    typeof marks.paymentStartedVia !== 'string' ||
    !CAPTURE_AFTER_CANCEL.includes(marks.paymentStartedVia as StartedGateway)
  ) {
    return false;
  }
  const at =
    typeof marks.paymentStartedAt === 'string'
      ? Date.parse(marks.paymentStartedAt)
      : Number.NaN;
  if (!Number.isFinite(at)) return false;
  return now.getTime() - at < PAYMENT_IN_FLIGHT_MINUTES * 60_000;
}

interface StartClient {
  $transaction<T>(fn: (tx: StartTx) => Promise<T>): Promise<T>;
}
interface StartTx {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  order: {
    findFirst(args: {
      where: { id: string; businessId: string };
      select: {
        timestamps: true;
        status: true;
        paymentStatus: true;
        balanceDue: true;
      };
    }): Promise<{
      timestamps: unknown;
      status: string;
      paymentStatus: string;
      balanceDue: unknown;
    } | null>;
    updateMany(args: {
      where: { id: string; businessId: string };
      data: { timestamps: object };
    }): Promise<{ count: number }>;
  };
}

/**
 * Record that the customer is starting a gateway payment, under the order
 * lock (so it can't interleave with a cancel or the sweep). Also bumps
 * `updatedAt`, which the sweep reads. Not best effort: if this fails the
 * payment must not start, or it would be invisible to both guards.
 *
 * The order is re-checked under the lock: a cancel or expiry that committed
 * between the caller's read and here wins, and the payment is refused before
 * any gateway call (money-path re-review R1).
 *
 * Returns the start (its id and the marks it replaced), which
 * `clearPaymentStarted` takes to undo exactly this start.
 */
export async function markPaymentStarted(
  prisma: StartClient,
  businessId: string,
  orderId: string,
  gateway: StartedGateway,
  now: Date = new Date(),
): Promise<PaymentStart> {
  const startId = randomUUID();
  const previous = await prisma.$transaction(async (tx) => {
    await lockStartedOrder(tx, businessId, orderId);
    const row = await tx.order.findFirst({
      where: { id: orderId, businessId },
      select: {
        timestamps: true,
        status: true,
        paymentStatus: true,
        balanceDue: true,
      },
    });
    assertStartable(row);
    const current = (row.timestamps as Record<string, unknown> | null) ?? {};
    const timestamps = {
      ...current,
      paymentStartedAt: now.toISOString(),
      paymentStartedVia: gateway,
      paymentStartId: startId,
    };
    await tx.order.updateMany({
      where: { id: orderId, businessId },
      data: { timestamps },
    });
    return marksOf(current);
  });
  return { businessId, orderId, gateway, startId, previous };
}

/** Under the lock: the order is still there, open and owes money. */
function assertStartable(
  row: { status: string; paymentStatus: string; balanceDue: unknown } | null,
): asserts row {
  if (!row) throw new NotFoundException('Order not found');
  if (row.status === 'cancelled') {
    throw new BadRequestException('This order was cancelled');
  }
  if (
    !isPayableOrderPaymentStatus(row.paymentStatus) ||
    !(Number(row.balanceDue) > 0)
  ) {
    throw new BadRequestException('Nothing is due on this order');
  }
}

/** The payment-start marks present in `timestamps` (absent keys left out). */
function marksOf(timestamps: Record<string, unknown>): PaymentStartedMarks {
  const marks: Record<string, unknown> = {};
  for (const key of MARK_KEYS) {
    if (timestamps[key] !== undefined) marks[key] = timestamps[key];
  }
  return marks;
}

/** Take the order's row lock inside `tx` (404 when it is gone). */
async function lockStartedOrder(
  tx: StartTx,
  businessId: string,
  orderId: string,
): Promise<void> {
  const locked = await lockOrderForPayment(
    tx as unknown as Parameters<typeof lockOrderForPayment>[0],
    orderId,
    businessId,
  );
  if (!locked) throw new NotFoundException('Order not found');
}

/** The start a `clearPaymentStarted` undoes (what `markPaymentStarted` returned). */
export interface PaymentStart {
  businessId: string;
  orderId: string;
  gateway: StartedGateway;
  /** Unique per start: two starts in the same millisecond still differ. */
  startId: string;
  /** The marks this start replaced (an earlier Stripe start, say). */
  previous: PaymentStartedMarks;
}

/**
 * CH-2b: undo a `markPaymentStarted` whose gateway call failed (no checkout
 * exists, so nothing can capture). Left in place, the mark would block the
 * guest's cancel and the unpaid-order sweep for `PAYMENT_IN_FLIGHT_MINUTES`
 * for a payment that never started. Under the same order lock, and only when
 * the marks are still this start's (`paymentStartId`): a newer start (another
 * tab) keeps its own. The marks this start replaced are put back, so an
 * earlier Stripe 3DS still open keeps its guard (its own expiry applies).
 * The compensation of a failure, so callers log rather than rethrow its
 * errors over the gateway's.
 */
export async function clearPaymentStarted(
  prisma: StartClient,
  start: PaymentStart,
): Promise<boolean> {
  const { businessId, orderId } = start;
  return prisma.$transaction(async (tx) => {
    await lockStartedOrder(tx, businessId, orderId);
    const row = await tx.order.findFirst({
      where: { id: orderId, businessId },
      select: {
        timestamps: true,
        status: true,
        paymentStatus: true,
        balanceDue: true,
      },
    });
    const marks = (row?.timestamps ?? {}) as Record<string, unknown>;
    if (!row || marks.paymentStartId !== start.startId) return false;
    const timestamps = { ...marks };
    for (const key of MARK_KEYS) delete timestamps[key];
    await tx.order.updateMany({
      where: { id: orderId, businessId },
      data: { timestamps: { ...timestamps, ...start.previous } },
    });
    return true;
  });
}
