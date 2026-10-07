import { HttpException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';
// The file, not the barrel: the barrel loads controllers Jest can't parse.
import { OrderService } from 'src/modules/order/order.service';

/**
 * BE-OO-06 (PRD 06 ONL-FR-68, Q3; decided 2026-10-07): an online order the
 * customer chose to pay through a gateway, and never paid, is cancelled after
 * 30 minutes so the restaurant isn't left holding it. Cash and pay-at-counter
 * orders never expire. QR orders never expire either, except one that must be
 * prepaid (BE-OO-30, `prepayRequired`): unpaid and untouched for 30 minutes,
 * it is cancelled the same way.
 *
 * "Untouched for 30 minutes" is the order row's `updatedAt`: starting a
 * payment (Razorpay order, Stripe intent, Dodo checkout) touches the row, so a
 * customer mid-payment gets a fresh 30 minutes, and any staff edit does too.
 * An open gateway attempt or a pending self-report also keeps it alive. All
 * of that is re-checked under the order lock by `OrderService`, so the sweep
 * is idempotent and loses every race to a payment or an accept.
 *
 * Nothing to release on stock: inventory is deducted on completion only. The
 * coupon redemption and the pending delivery row are released by the
 * `order.status_changed` listeners, exactly as for a staff cancel.
 */
export const UNPAID_ONLINE_ORDER_EXPIRY_MINUTES = 30;

/** Online checkout methods that mean "I will pay through a gateway". */
export const GATEWAY_PREPAID_METHODS: readonly string[] = [
  'razorpay',
  'stripe',
  'dodo',
];

/** Rows looked at per sweep; the next sweep picks up the rest. */
const BATCH = 200;

interface ExpiryCandidate {
  orderSource: string | null;
  /** BE-OO-30: a QR order over the prepay threshold. */
  prepayRequired?: boolean | null;
  status: string;
  paymentStatus: string;
  customerInfo: unknown;
  createdAt: Date;
  updatedAt: Date;
}

/** Whether this order is the kind the sweep expires (ignoring its age). */
export function isExpirableOnlineOrder(order: ExpiryCandidate): boolean {
  const method = (order.customerInfo as { paymentMethod?: unknown } | null)
    ?.paymentMethod;
  if (order.orderSource === 'customer_qr') {
    return (
      order.prepayRequired === true &&
      order.status === 'pending_approval' &&
      order.paymentStatus === 'pending'
    );
  }
  return (
    order.orderSource === 'online' &&
    order.status === 'pending_approval' &&
    order.paymentStatus === 'pending' &&
    typeof method === 'string' &&
    GATEWAY_PREPAID_METHODS.includes(method)
  );
}

/**
 * When an expirable order will expire if nothing touches it, for the tracker
 * ("Pay within 30 minutes"); null for orders that never expire.
 */
export function unpaidOrderExpiresAt(order: ExpiryCandidate): Date | null {
  if (!isExpirableOnlineOrder(order)) return null;
  const last = Math.max(order.createdAt.getTime(), order.updatedAt.getTime());
  return new Date(last + UNPAID_ONLINE_ORDER_EXPIRY_MINUTES * 60_000);
}

@Injectable()
export class OnlineOrderExpiryService {
  private readonly logger = new Logger(OnlineOrderExpiryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderService: OrderService,
  ) {}

  @Cron('*/5 * * * *')
  @CronLock('online-order:unpaid-expiry', { ttlMs: 4 * 60 * 1000 })
  async sweep(): Promise<void> {
    await this.expireUnpaidOrders();
  }

  /** One pass; returns the ids it expired. `now` is for tests. */
  async expireUnpaidOrders(now: Date = new Date()): Promise<string[]> {
    const cutoff = new Date(
      now.getTime() - UNPAID_ONLINE_ORDER_EXPIRY_MINUTES * 60_000,
    );
    const candidates = await this.prisma.order.findMany({
      where: {
        status: 'pending_approval',
        paymentStatus: 'pending',
        deletedAt: null,
        updatedAt: { lt: cutoff },
        // In the query, not after it: unaccepted cash orders never expire,
        // and must not fill every batch ahead of the ones that do.
        OR: [
          ...GATEWAY_PREPAID_METHODS.map((method) => ({
            orderSource: 'online',
            customerInfo: { path: ['paymentMethod'], equals: method },
          })),
          // BE-OO-30: QR orders that must be paid before staff accept them.
          { orderSource: 'customer_qr', prepayRequired: true },
        ],
      },
      orderBy: { updatedAt: 'asc' },
      take: BATCH,
      select: {
        id: true,
        restaurantId: true,
        orderSource: true,
        prepayRequired: true,
        status: true,
        paymentStatus: true,
        customerInfo: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    const expired: string[] = [];
    for (const order of candidates) {
      if (!isExpirableOnlineOrder(order)) continue;
      try {
        await this.orderService.expireUnpaidOrder(
          order.restaurantId,
          order.id,
          cutoff,
        );
        expired.push(order.id);
      } catch (err) {
        // Refused under the lock (paid, accepted, touched, an attempt open):
        // the order is alive, which is the point. Anything else is logged and
        // retried next sweep.
        if (!(err instanceof HttpException)) {
          this.logger.error(
            `Unpaid-order expiry failed for ${order.id}: ${err}`,
          );
        }
      }
    }
    if (expired.length > 0) {
      this.logger.log(`Expired ${expired.length} unpaid online order(s)`);
    }
    return expired;
  }
}
