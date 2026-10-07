import { BadRequestException, NotFoundException } from '@nestjs/common';
import { lockOrderForPayment } from './order-payment.util';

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
}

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
      where: { id: string; restaurantId: string };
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
      where: { id: string; restaurantId: string };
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
 */
export async function markPaymentStarted(
  prisma: StartClient,
  restaurantId: string,
  orderId: string,
  gateway: StartedGateway,
  now: Date = new Date(),
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const locked = await lockOrderForPayment(
      tx as unknown as Parameters<typeof lockOrderForPayment>[0],
      orderId,
      restaurantId,
    );
    if (!locked) throw new NotFoundException('Order not found');
    const row = await tx.order.findFirst({
      where: { id: orderId, restaurantId },
      select: {
        timestamps: true,
        status: true,
        paymentStatus: true,
        balanceDue: true,
      },
    });
    if (!row) throw new NotFoundException('Order not found');
    if (row.status === 'cancelled') {
      throw new BadRequestException('This order was cancelled');
    }
    if (
      !['pending', 'partial'].includes(row.paymentStatus) ||
      !(Number(row.balanceDue) > 0)
    ) {
      throw new BadRequestException('Nothing is due on this order');
    }
    const timestamps = {
      ...((row?.timestamps as Record<string, unknown> | null) ?? {}),
      paymentStartedAt: now.toISOString(),
      paymentStartedVia: gateway,
    };
    await tx.order.updateMany({
      where: { id: orderId, restaurantId },
      data: { timestamps },
    });
  });
}
