import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import { NotificationService } from './notification.service';
import {
  guestOrigin,
  primaryFrontendUrl,
  normalizePhone,
} from 'src/lib/common/utils';
import { openContact } from 'src/lib/crypto';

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

  constructor(private readonly notifications: NotificationService) {}

  @OnEvent('order.status_changed')
  async handleStatusChanged(event: OrderStatusChangedEvent) {
    try {
      const order = event.order as OrderLike | undefined;
      if (!order || order.orderChannel !== 'online') return;

      // Sealed at rest (compliance PR-2): opened only to send.
      const info = openContact(order.customerInfo) as CustomerInfo;
      const phone = toSendablePhone(info.phone);
      if (!phone) return;

      const message = buildMessage(event.newStatus, {
        orderNumber: order.orderNumber,
        orderType: order.orderType,
        reason: order.cancelReason,
        trackUrl: trackUrl(info.trackingToken),
      });
      if (!message) return; // status the customer doesn't need an SMS for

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
  trackingToken?: string | null;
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

function buildMessage(
  newStatus: string,
  ctx: {
    orderNumber: string;
    orderType?: string | null;
    reason?: string | null;
    trackUrl: string;
  },
): string | null {
  const n = ctx.orderNumber;
  const isDelivery = ctx.orderType === 'delivery';
  const track = ctx.trackUrl ? ` Track: ${ctx.trackUrl}` : '';

  switch (newStatus) {
    case 'active':
      return `Order #${n} confirmed — we've started on it!${track}`;
    case 'ready':
      return isDelivery
        ? `Order #${n} is packed and ready to go.${track}`
        : `Order #${n} is ready for pickup!${track}`;
    case 'serving':
      // Only meaningful for delivery ("out for delivery").
      return isDelivery ? `Order #${n} is out for delivery 🛵${track}` : null;
    case 'completed':
      return `Order #${n} is complete. Thanks for ordering! 🙏`;
    case 'cancelled':
      return ctx.reason
        ? `Order #${n} was cancelled: ${ctx.reason}`
        : `Order #${n} was cancelled. Please contact us if this was a mistake.`;
    default:
      return null; // preparing, pending_approval, refunded, etc.
  }
}
