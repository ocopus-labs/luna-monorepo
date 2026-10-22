import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { guestLocale, pick, type ServerLocale } from 'src/lib/i18n/locale';
import { ORDER_SMS_COPY } from './order-sms-copy';
import { OnEvent } from '@nestjs/event-emitter';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import { NotificationService } from './notification.service';
import {
  guestOrigin,
  primaryFrontendUrl,
  normalizePhone,
} from 'src/lib/common/utils';
import { openContact } from 'src/lib/crypto';
import { guestNotifyAllows, resolveGuestNotifyPrefs } from '@ocopus/domain';

/**
 * Sends transactional SMS to online-ordering customers as their order moves
 * through the fulfilment stages. Listens on the same `order.status_changed`
 * event the staff WebSocket/analytics listener uses, so it adds no latency to
 * the status-update request path and never blocks it (all failures are logged,
 * not thrown).
 *
 * Only fires for customer-facing online orders that carry a phone number, and
 * only on stages a customer cares about — keeping SMS spend and noise down.
 */
@Injectable()
export class OrderNotificationListener {
  private readonly logger = new Logger(OrderNotificationListener.name);

  constructor(
    private readonly notifications: NotificationService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  /** The business settings blob (guest languages), tenant-scoped; {} on failure. */
  private async storefrontSettings(businessId: string): Promise<unknown> {
    if (!this.prisma) return {};
    try {
      const row = await this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { settings: true },
      });
      return row?.settings ?? {};
    } catch {
      return {};
    }
  }

  /**
   * CX10: the guest's own "order updates by text" switch, when the order was
   * placed from an account (a guest without one has no switch: texts go as
   * before). Unreadable → allowed (a transactional text is the safe default).
   */
  private async smsAllowed(endCustomerId: unknown): Promise<boolean> {
    if (!this.prisma || typeof endCustomerId !== 'string' || !endCustomerId) {
      return true;
    }
    try {
      const row = await this.prisma.endCustomer.findUnique({
        where: { id: endCustomerId },
        select: { notifyPrefs: true },
      });
      if (!row) return true;
      return guestNotifyAllows(
        resolveGuestNotifyPrefs(row.notifyPrefs),
        'orders',
        'sms',
      );
    } catch {
      return true;
    }
  }

  @OnEvent('order.status_changed')
  async handleStatusChanged(event: OrderStatusChangedEvent) {
    try {
      const order = event.order as OrderLike | undefined;
      if (!order || order.orderChannel !== 'online') return;

      // Sealed at rest (compliance PR-2): opened only to send.
      const info = openContact(order.customerInfo) as CustomerInfo;
      const phone = toSendablePhone(info.phone);
      if (!phone) return;

      // The guest's language: the one they ordered in (i18n PR 4 stores
      // it at checkout), else the business's default guest language.
      const locale = guestLocale(
        info.locale,
        await this.storefrontSettings(event.businessId),
      );
      const message = buildMessage(
        event.newStatus,
        {
          orderNumber: order.orderNumber,
          orderType: order.orderType,
          reason: order.cancelReason,
          trackUrl: trackUrl(info.trackingToken),
        },
        locale,
      );
      if (!message) return; // status the customer doesn't need an SMS for
      if (!(await this.smsAllowed(info.endCustomerId))) return;

      await this.notifications.sendSms(event.businessId, phone, message);
      this.logger.log(
        `Order SMS queued for #${order.orderNumber} → ${event.newStatus}`,
      );
    } catch (err) {
      // Never let a notification failure affect the order status update.
      this.logger.warn(`Order status SMS failed: ${String(err)}`);
    }
  }
}

interface OrderLike {
  orderNumber: string;
  orderChannel?: string | null;
  orderType?: string | null;
  cancelReason?: string | null;
  customerInfo?: unknown;
}

interface CustomerInfo {
  phone?: string | null;
  /** The checkout language (i18n PR 4). */
  locale?: string | null;
  trackingToken?: string | null;
  /** The account that placed it (CX10: its SMS switch). */
  endCustomerId?: string | null;
}

/**
 * Resolve the number to send to, in E.164.
 *
 * The previous digit-count check returned the *original* string, so a customer
 * who typed `9876543210` had it dispatched with no country code, and
 * `09876543210` went out with a leading zero — both rejected or misrouted by
 * any real gateway. Gateways require E.164, so anything that can't be expressed
 * that way is not sendable and is dropped here rather than paid for.
 */
function toSendablePhone(phone?: string | null): string | null {
  return normalizePhone(phone);
}

function trackUrl(trackingToken?: string | null): string {
  // Deliberately no localhost fallback: this URL goes out over SMS, and an
  // unreachable localhost link is worse for the customer than no link at all.
  if (!trackingToken) return '';
  // The guest origin (PR D1) serves the tracker at `/track/<token>`, shorter
  // for SMS; without one the app origin's `/order/track/<token>` as before.
  if (process.env.GUEST_ORIGIN?.trim()) {
    return `${guestOrigin()}/track/${trackingToken}`;
  }
  if (!process.env.FRONTEND_URL) return '';
  const base = primaryFrontendUrl();
  return base ? `${base}/order/track/${trackingToken}` : '';
}

/** The SMS for a status, in the guest's language; null = no SMS for it. */
export function buildMessage(
  newStatus: string,
  ctx: {
    orderNumber: string;
    orderType?: string | null;
    reason?: string | null;
    trackUrl: string;
  },
  locale: ServerLocale = 'en',
): string | null {
  const t = pick(ORDER_SMS_COPY, locale);
  const n = ctx.orderNumber;
  const isDelivery = ctx.orderType === 'delivery';
  const track = ctx.trackUrl ? t.track(ctx.trackUrl) : '';

  switch (newStatus) {
    case 'active':
      return t.confirmed(n, track);
    case 'ready':
      return isDelivery ? t.readyDelivery(n, track) : t.readyPickup(n, track);
    case 'serving':
      // Only meaningful for delivery ("out for delivery").
      return isDelivery ? t.outForDelivery(n, track) : null;
    case 'completed':
      return t.completed(n);
    case 'cancelled':
      // The reason is the staff's own words, sent as typed.
      return ctx.reason ? t.cancelledReason(n, ctx.reason) : t.cancelled(n);
    default:
      return null; // preparing, pending_approval, refunded, etc.
  }
}
