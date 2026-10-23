import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  GUEST_PUSH_LIMITS,
  type BookingEvent,
  guestNotifyAllows,
  resolveGuestNotifyPrefs,
  type GuestNotifyPrefs,
  type GuestPushEvent,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MailService } from 'src/modules/mail/mail.service';
import { PushConfigService } from 'src/modules/push';
import { pushTopic, type PushContent } from 'src/modules/push/push-payload';
import type { PushTarget } from 'src/modules/push/senders/push-sender';
import { decryptField, openContact } from 'src/lib/crypto';
import {
  guestAccountUrl,
  guestBookingUrl,
  guestReceiptUrl,
  guestTrackUrl,
} from 'src/lib/common/utils/frontend-url.util';
import { publicTimeZone } from 'src/lib/common/utils/public-time-zone.util';
import { guestLocale, type ServerLocale } from 'src/lib/i18n/locale';
import { signGuestUnsubscribeToken } from 'src/lib/notify/guest-unsubscribe-token';
import { API_PUBLIC_PATH, apiPublicUrl } from './guest-notify-urls';
import { bookingWhen, guestEmailCopy, guestPushBody } from './guest-copy';
import { GuestChannelsService } from './guest-channels.service';
import {
  GUEST_NOTIFY_QUEUE,
  type GuestNotifyEventJob,
  type GuestOrderEvent,
  type GuestPushSendJob,
} from './guest-notify-queue';

/** A transient push failure: BullMQ retries the job with backoff. */
export class RetryableGuestPushError extends Error {
  constructor(readonly reason: string) {
    super(`retryable guest push failure: ${reason}`);
    this.name = 'RetryableGuestPushError';
  }
}

/** Order moments that get an email (plan §10). */
const EMAIL_EVENTS = new Set<GuestOrderEvent>([
  'order_placed',
  'order_cancelled',
  'refund_started',
]);
/** Order moments that get a push. */
const PUSH_EVENTS = new Set<GuestOrderEvent>([
  'order_accepted',
  'order_ready',
  'order_out_for_delivery',
  'order_delivered',
  'order_cancelled',
  'refund_started',
]);

const BLOCKED_BUSINESS = new Set(['deleted', 'suspended']);

/** What one event run did (logs and tests; counts only). */
export interface GuestNotifyResult {
  email: 'sent' | 'suppressed' | 'skipped';
  /** Why nothing went out on email (`prefs`, `no-verified-email`, …). */
  emailReason?: string;
  push: number;
  pushReason?: string;
  /** CX11: the flagged booking SMS (`off` until DLT). */
  sms?: string;
}

function orderLabel(o: {
  dailyNumber: number | null;
  orderNumber: string;
}): string {
  if (o.dailyNumber) return String(o.dailyNumber);
  const parts = o.orderNumber.split('-');
  return parts[parts.length - 1] || o.orderNumber;
}

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

/**
 * Guest notifications (consumer-pages-plan v2 §10, CX10): email and web push
 * for an order's moments and a review reply, in the order's language
 * (`guestLocale(customerInfo.locale, business settings)`).
 *
 * Every switch is checked here, at send time: the guest's own preferences
 * (`end_customers.notify_prefs`), email only to a verified account address,
 * push only to browsers that turned it on, `MAIL_DELIVERY` (MailService) and
 * the VAPID configuration (the sender). A suspended or deleted business sends
 * nothing. Every read names `restaurantId` (the event's business).
 */
@Injectable()
export class GuestNotifyService {
  private readonly logger = new Logger(GuestNotifyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly push: PushConfigService,
    @Optional()
    @InjectQueue(GUEST_NOTIFY_QUEUE)
    private readonly queue?: Queue,
    @Optional() private readonly channels?: GuestChannelsService,
  ) {}

  /** The account's switches, or null for a guest without one (everything on). */
  private async prefsOf(
    endCustomerId: string | null,
  ): Promise<GuestNotifyPrefs | null> {
    if (!endCustomerId) return null;
    const row = await this.prisma.endCustomer.findUnique({
      where: { id: endCustomerId },
      select: { notifyPrefs: true },
    });
    return row ? resolveGuestNotifyPrefs(row.notifyPrefs) : null;
  }

  /** The verified account email, or null (never the address typed at checkout). */
  private async verifiedEmail(
    endCustomerId: string | null,
  ): Promise<string | null> {
    if (!endCustomerId) return null;
    const ec = await this.prisma.endCustomer.findUnique({
      where: { id: endCustomerId },
      select: { email: true, emailVerified: true, deletionRequestedAt: true },
    });
    if (!ec?.email || !ec.emailVerified || ec.deletionRequestedAt) return null;
    return ec.email;
  }

  async handle(
    job: GuestNotifyEventJob,
    jobId: string,
  ): Promise<GuestNotifyResult> {
    if (job.kind === 'order') return this.orderEvent(job, jobId);
    if (job.kind === 'booking') return this.bookingEvent(job, jobId);
    return this.reviewReply(job, jobId);
  }

  // ─────────────────────────────── Orders ───────────────────────────────

  private async orderEvent(
    job: Extract<GuestNotifyEventJob, { kind: 'order' }>,
    jobId: string,
  ): Promise<GuestNotifyResult> {
    const order = await this.prisma.order.findFirst({
      where: { id: job.orderId, restaurantId: job.businessId, deletedAt: null },
      select: {
        id: true,
        restaurantId: true,
        orderNumber: true,
        dailyNumber: true,
        orderType: true,
        orderChannel: true,
        trackingToken: true,
        timestamps: true,
        customerInfo: true,
        endCustomerId: true,
      },
    });
    const none: GuestNotifyResult = { email: 'skipped', push: 0 };
    if (!order?.trackingToken)
      return { ...none, emailReason: 'no-order', pushReason: 'no-order' };
    // The guest cancelled it themselves: nothing to tell them.
    const stamps = (order.timestamps ?? {}) as { cancelledBy?: unknown };
    if (job.event === 'order_cancelled' && stamps.cancelledBy === 'customer') {
      return { ...none, emailReason: 'by-guest', pushReason: 'by-guest' };
    }
    const business = await this.prisma.restaurant.findUnique({
      where: { id: order.restaurantId },
      select: { name: true, settings: true, status: true, currency: true },
    });
    if (!business || BLOCKED_BUSINESS.has(business.status)) {
      return { ...none, emailReason: 'business', pushReason: 'business' };
    }

    // Opened only here, to send; never logged.
    const info = openContact(order.customerInfo) as {
      locale?: unknown;
      endCustomerId?: unknown;
    };
    // The placing account (QA-6 P1-3: the column, set for every signed-in
    // checkout, Google sign-ins included; the JSON copy for older orders).
    const endCustomerId =
      order.endCustomerId ??
      (typeof info.endCustomerId === 'string' ? info.endCustomerId : null);
    const locale = guestLocale(info.locale, business.settings);
    const prefs = await this.prefsOf(endCustomerId);
    const label = orderLabel(order);
    const delivery = order.orderType === 'delivery';
    const trackUrl = guestTrackUrl(order.trackingToken);
    const result: GuestNotifyResult = { email: 'skipped', push: 0 };

    // Push first: its fan-out is idempotent per browser, so a retried job
    // (an email that failed) never pushes twice.
    if (PUSH_EVENTS.has(job.event)) {
      if (!guestNotifyAllows(prefs, 'orders', 'push')) {
        result.pushReason = 'prefs';
      } else {
        const content = this.content(job.event as GuestPushEvent, locale, {
          title: business.name,
          body: guestPushBody(job.event as GuestPushEvent, locale, {
            order: label,
            delivery,
            business: business.name,
          }),
          url: trackUrl,
          tag: `guest-order:${order.id}`,
          topicSeed: `guest-order:${order.id}`,
          orderId: order.id,
          urgent:
            job.event === 'order_ready' ||
            job.event === 'order_out_for_delivery',
        });
        result.push = await this.fanOut(
          job.businessId,
          { orderId: order.id, endCustomerId },
          job.event as GuestPushEvent,
          content,
          jobId,
        );
        if (!result.push) result.pushReason = 'no-browser';
      }
    }

    if (EMAIL_EVENTS.has(job.event)) {
      if (order.orderChannel !== 'online') {
        result.emailReason = 'not-online';
      } else if (!guestNotifyAllows(prefs, 'orders', 'email')) {
        result.emailReason = 'prefs';
      } else {
        const to = await this.verifiedEmail(endCustomerId);
        if (!to) {
          result.emailReason = 'no-verified-email';
        } else {
          const t = guestEmailCopy(locale);
          const base = {
            business: business.name,
            order: label,
            delivery,
            trackUrl,
            receiptUrl: guestReceiptUrl(order.trackingToken),
          };
          let copy;
          if (job.event === 'order_placed') {
            copy = t.orderPlaced(base);
          } else if (job.event === 'order_cancelled') {
            copy = t.orderCancelled({ ...base, reason: null });
          } else {
            const amount = await this.refundAmount(
              order.restaurantId,
              order.id,
              job.refundId,
            );
            if (amount === null) {
              result.emailReason = 'no-refund';
              return result;
            }
            copy = t.refundStarted({
              ...base,
              amount: money(amount, business.currency || 'INR'),
            });
          }
          const sent = await this.mail.sendGuestNotice(to, copy, locale, {
            fromName: business.name,
            footerNote: t.because(business.name),
            idempotencyKey: jobId,
          });
          result.email = sent.suppressed ? 'suppressed' : 'sent';
        }
      }
    }
    return result;
  }

  /** The refund's amount (pending or completed only), tenant-scoped. */
  private async refundAmount(
    restaurantId: string,
    orderId: string,
    refundId?: string,
  ): Promise<number | null> {
    const row = await this.prisma.refund.findFirst({
      where: {
        restaurantId,
        status: { in: ['pending', 'completed'] },
        ...(refundId && { id: refundId }),
        payment: { orderId, restaurantId, deletedAt: null },
      },
      select: { amount: true },
      orderBy: { refundedAt: 'desc' },
    });
    const n = row ? Number(row.amount) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  // ─────────────────────────────── Review reply ───────────────────────────────

  private async reviewReply(
    job: Extract<GuestNotifyEventJob, { kind: 'review_reply' }>,
    jobId: string,
  ): Promise<GuestNotifyResult> {
    const review = await this.prisma.businessReview.findFirst({
      where: {
        id: job.reviewId,
        restaurantId: job.businessId,
        reply: { not: null },
        hiddenAt: null,
      },
      select: {
        id: true,
        reply: true,
        endCustomerId: true,
        order: { select: { customerInfo: true, restaurantId: true } },
        restaurant: { select: { name: true, settings: true, status: true } },
      },
    });
    const none: GuestNotifyResult = { email: 'skipped', push: 0 };
    // Only a signed-in author hears back: a review with no account has no address.
    if (!review?.reply || !review.endCustomerId)
      return { ...none, emailReason: 'no-account', pushReason: 'no-account' };
    if (BLOCKED_BUSINESS.has(review.restaurant.status))
      return { ...none, emailReason: 'business', pushReason: 'business' };

    const info = openContact(review.order?.customerInfo) as {
      locale?: unknown;
    };
    const locale = guestLocale(info.locale, review.restaurant.settings);
    const prefs = await this.prefsOf(review.endCustomerId);
    const business = review.restaurant.name;
    const reviewsUrl = guestAccountUrl('reviews');
    const result: GuestNotifyResult = { email: 'skipped', push: 0 };

    if (!guestNotifyAllows(prefs, 'reviewReplies', 'push')) {
      result.pushReason = 'prefs';
    } else {
      const content = this.content('review_reply', locale, {
        title: business,
        body: guestPushBody('review_reply', locale, { business }),
        url: reviewsUrl,
        tag: `guest-review:${review.id}`,
        topicSeed: `guest-review:${review.id}`,
        ttlSeconds: 86_400,
      });
      result.push = await this.fanOut(
        job.businessId,
        { orderId: null, endCustomerId: review.endCustomerId },
        'review_reply',
        content,
        jobId,
      );
      if (!result.push) result.pushReason = 'no-browser';
    }

    if (!guestNotifyAllows(prefs, 'reviewReplies', 'email')) {
      result.emailReason = 'prefs';
      return result;
    }
    const to = await this.verifiedEmail(review.endCustomerId);
    if (!to) {
      result.emailReason = 'no-verified-email';
      return result;
    }
    const token = signGuestUnsubscribeToken({
      endCustomerId: review.endCustomerId,
      type: 'reviewReplies',
    });
    const oneClick = apiPublicUrl(`${API_PUBLIC_PATH.unsubscribe}/${token}`);
    const t = guestEmailCopy(locale);
    const sent = await this.mail.sendGuestNotice(
      to,
      t.reviewReply({
        business,
        reply: review.reply,
        reviewsUrl,
        manageUrl: guestAccountUrl('notifications'),
      }),
      locale,
      {
        fromName: business,
        footerNote: t.because(business),
        idempotencyKey: jobId,
        // RFC 2369 / 8058: one-click unsubscribe (review replies aren't transactional).
        headers: {
          'List-Unsubscribe': `<${oneClick}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      },
    );
    result.email = sent.suppressed ? 'suppressed' : 'sent';
    return result;
  }

  // ─────────────────────────────── Bookings (CX11) ───────────────────────────────

  /**
   * An online booking moment: email (verified account address only), push
   * to the account's browsers, and the flagged SMS (`BOOKING_SMS_ENABLE` +
   * DLT template; off by default). The guest's language is the one they
   * booked in (if the business still offers it). Nothing goes out when the
   * guest cancelled it themselves or staff marked the request as spam.
   */
  private async bookingEvent(
    job: Extract<GuestNotifyEventJob, { kind: 'booking' }>,
    jobId: string,
  ): Promise<GuestNotifyResult> {
    const none: GuestNotifyResult = { email: 'skipped', push: 0 };
    const booking = await this.prisma.reservation.findFirst({
      where: {
        id: job.reservationId,
        restaurantId: job.businessId,
        source: 'online',
      },
      select: {
        id: true,
        trackingToken: true,
        endCustomerId: true,
        locale: true,
        partySize: true,
        startsAt: true,
        cancellationReason: true,
        cancelledBy: true,
        spamAt: true,
      },
    });
    if (!booking?.trackingToken || !booking.startsAt)
      return { ...none, emailReason: 'no-booking', pushReason: 'no-booking' };
    if (job.event === 'booking_cancelled') {
      if (booking.spamAt)
        return { ...none, emailReason: 'spam', pushReason: 'spam' };
      if (booking.cancelledBy === 'guest')
        return { ...none, emailReason: 'by-guest', pushReason: 'by-guest' };
    }
    const business = await this.prisma.restaurant.findUnique({
      where: { id: job.businessId },
      select: { name: true, settings: true, status: true, timezone: true },
    });
    if (!business || BLOCKED_BUSINESS.has(business.status)) {
      return { ...none, emailReason: 'business', pushReason: 'business' };
    }
    const locale = guestLocale(booking.locale, business.settings);
    const prefs = await this.prefsOf(booking.endCustomerId);
    const when = bookingWhen(
      booking.startsAt,
      publicTimeZone(business.timezone),
      locale,
    );
    const bookingUrl = guestBookingUrl(booking.trackingToken);
    const result: GuestNotifyResult = { email: 'skipped', push: 0 };
    const event: BookingEvent = job.event;

    if (!guestNotifyAllows(prefs, 'bookings', 'push')) {
      result.pushReason = 'prefs';
    } else if (!booking.endCustomerId) {
      result.pushReason = 'no-account';
    } else {
      const content = this.content(event, locale, {
        title: business.name,
        body: guestPushBody(event, locale, { business: business.name, when }),
        url: bookingUrl,
        tag: `guest-booking:${booking.id}`,
        topicSeed: `guest-booking:${booking.id}`,
        ttlSeconds: 86_400,
      });
      result.push = await this.fanOut(
        job.businessId,
        { orderId: null, endCustomerId: booking.endCustomerId },
        event,
        content,
        jobId,
        booking.id,
      );
      if (!result.push) result.pushReason = 'no-browser';
    }

    if (!guestNotifyAllows(prefs, 'bookings', 'email')) {
      result.emailReason = 'prefs';
    } else {
      const to = await this.verifiedEmail(booking.endCustomerId);
      if (!to) {
        result.emailReason = 'no-verified-email';
      } else {
        const t = guestEmailCopy(locale);
        const ctx = {
          business: business.name,
          when,
          partySize: booking.partySize,
          bookingUrl,
        };
        const copy =
          event === 'booking_requested'
            ? t.bookingRequested(ctx)
            : event === 'booking_confirmed'
              ? t.bookingConfirmed(ctx)
              : t.bookingCancelled({
                  ...ctx,
                  reason: booking.cancellationReason ?? null,
                });
        const sent = await this.mail.sendGuestNotice(to, copy, locale, {
          fromName: business.name,
          footerNote: t.because(business.name),
          idempotencyKey: jobId,
        });
        result.email = sent.suppressed ? 'suppressed' : 'sent';
      }
    }

    // The flagged text (off until DLT): only to the account's verified phone
    // (staff can edit a booking's phone; the link must not follow an edit),
    // never after a deletion request. Never logged.
    if (this.channels) {
      try {
        const account = booking.endCustomerId
          ? await this.prisma.endCustomer.findUnique({
              where: { id: booking.endCustomerId },
              select: {
                phoneNumber: true,
                phoneNumberVerified: true,
                deletionRequestedAt: true,
              },
            })
          : null;
        const phone =
          account?.phoneNumberVerified && !account.deletionRequestedAt
            ? account.phoneNumber
            : null;
        result.sms = await this.channels.sendBookingSms(event, {
          businessId: job.businessId,
          reservationId: booking.id,
          businessName: business.name,
          phone,
          when,
          url: bookingUrl,
          locale,
          prefs,
        });
      } catch (err) {
        result.sms = 'failed';
        this.logger.warn(
          `Booking SMS not sent: ${(err as Error).name || 'error'}`,
        );
      }
    }
    return result;
  }

  // ─────────────────────────────── Push ───────────────────────────────

  private content(
    event: GuestPushEvent,
    locale: ServerLocale,
    c: {
      title: string;
      body: string;
      url: string;
      tag: string;
      topicSeed: string;
      orderId?: string;
      urgent?: boolean;
      ttlSeconds?: number;
    },
  ): PushContent {
    let path = c.url;
    try {
      const u = new URL(c.url);
      path = `${u.pathname}${u.search}`;
    } catch {
      /* keep the url */
    }
    return {
      kind: `guest:${event}`,
      lang: locale,
      title: c.title.slice(0, 80),
      body: c.body.slice(0, 180),
      tag: c.tag,
      topic: pushTopic(c.topicSeed),
      ttlSeconds: c.ttlSeconds ?? 3_600,
      urgency: c.urgent ? 'high' : 'normal',
      timeSensitive: !!c.urgent,
      androidChannel: 'orders',
      path,
      url: c.url,
      data: c.orderId ? { orderId: c.orderId } : {},
      sentAt: Date.now(),
    };
  }

  /**
   * One `push` job per browser that follows this order (by its link, scoped
   * to the order's business) or belongs to the guest's account. A browser on
   * both lists gets one push (de-duplicated by address hash).
   */
  private async fanOut(
    businessId: string,
    who: { orderId: string | null; endCustomerId: string | null },
    event: GuestPushEvent,
    content: PushContent,
    jobId: string,
    reservationId?: string,
  ): Promise<number> {
    if (!this.push.isChannelOn('webpush') || !this.queue) return 0;
    // An account that asked to be deleted hears nothing more (as email).
    const account = who.endCustomerId
      ? await this.prisma.endCustomer.findUnique({
          where: { id: who.endCustomerId },
          select: { deletionRequestedAt: true },
        })
      : null;
    const or = [
      ...(who.orderId
        ? [{ orderId: who.orderId, restaurantId: businessId }]
        : []),
      ...(account && !account.deletionRequestedAt
        ? [{ endCustomerId: who.endCustomerId }]
        : []),
    ];
    if (!or.length) return 0;
    // The tracker link holds the order's token (a credential): the job keeps
    // the order id only and `deliver` rebuilds the link, so Redis never
    // stores it.
    // A booking's link holds its tracker token too (CX11): rebuilt the same way.
    const stored: PushContent =
      who.orderId || reservationId
        ? { ...content, url: '', path: '' }
        : content;
    const subs = await this.prisma.guestPushSubscription.findMany({
      where: { OR: or },
      select: { id: true, addressHash: true },
      orderBy: { lastUsedAt: 'desc' },
      take: GUEST_PUSH_LIMITS.maxPerAccount + GUEST_PUSH_LIMITS.maxPerOrder,
    });
    const seen = new Set<string>();
    const jobs = subs
      .filter((s) =>
        seen.has(s.addressHash) ? false : (seen.add(s.addressHash), true),
      )
      .map((s) => ({
        name: 'push',
        data: {
          subscriptionId: s.id,
          businessId,
          event,
          content: stored,
          ...(who.orderId && { orderId: who.orderId }),
          ...(reservationId && { reservationId }),
        } satisfies GuestPushSendJob,
        // The event's job id (already `gn-…`) + the browser: one push each.
        opts: { jobId: `${jobId}-${s.id}`.replace(/:/g, '_') },
      }));
    if (jobs.length) await this.queue.addBulk(jobs);
    return jobs.length;
  }

  /** One browser (the `push` job). Only transient failures throw. */
  async deliver(
    job: GuestPushSendJob,
    attempt: { made: number; max: number },
  ): Promise<'sent' | 'prune' | 'retry' | 'failed' | 'drop' | 'skipped'> {
    const sub = await this.prisma.guestPushSubscription.findUnique({
      where: { id: job.subscriptionId },
      select: {
        id: true,
        endpoint: true,
        p256dh: true,
        auth: true,
        failureCount: true,
        restaurantId: true,
        orderId: true,
      },
    });
    if (!sub) return 'skipped';
    // An order-scoped row answers only to the business it was fanned out for.
    if (sub.orderId && sub.restaurantId !== job.businessId) return 'skipped';
    const sender = this.push.sender('webpush');
    if (!sender.enabled) return 'skipped';
    let content = job.content;
    if (job.orderId) {
      const order = await this.prisma.order.findFirst({
        where: {
          id: job.orderId,
          restaurantId: job.businessId,
          deletedAt: null,
        },
        select: { trackingToken: true },
      });
      if (!order?.trackingToken) return 'skipped';
      const url = guestTrackUrl(order.trackingToken);
      content = { ...content, url, path: new URL(url).pathname };
    } else if (job.reservationId) {
      const booking = await this.prisma.reservation.findFirst({
        where: { id: job.reservationId, restaurantId: job.businessId },
        select: { trackingToken: true },
      });
      if (!booking?.trackingToken) return 'skipped';
      const url = guestBookingUrl(booking.trackingToken);
      content = { ...content, url, path: new URL(url).pathname };
    }
    const target = GuestNotifyService.targetOf(sub);
    if (!target) {
      await this.prisma.guestPushSubscription.deleteMany({
        where: { id: sub.id },
      });
      return 'prune';
    }
    const outcome = await sender.send(target, content);
    switch (outcome.kind) {
      case 'sent':
        await this.prisma.guestPushSubscription.updateMany({
          where: { id: sub.id },
          data: { lastUsedAt: new Date(), failureCount: 0 },
        });
        return 'sent';
      case 'prune':
        // The browser unsubscribed or the address expired: forget it.
        await this.prisma.guestPushSubscription.deleteMany({
          where: { id: sub.id },
        });
        this.logger.log(`Guest push ${sub.id} pruned (${outcome.reason})`);
        return 'prune';
      case 'drop':
        this.logger.error(`Guest push to ${sub.id} dropped: ${outcome.reason}`);
        return 'drop';
      case 'retry':
        if (attempt.made + 1 < attempt.max)
          throw new RetryableGuestPushError(outcome.reason);
        await this.countFailure(sub.id, sub.failureCount, outcome.reason);
        return 'retry';
      case 'failed':
        await this.countFailure(sub.id, sub.failureCount, outcome.reason);
        return 'failed';
    }
  }

  private async countFailure(
    id: string,
    previous: number,
    reason: string,
  ): Promise<void> {
    const failures = previous + 1;
    if (failures >= GUEST_PUSH_LIMITS.dropAfterFailures) {
      await this.prisma.guestPushSubscription.deleteMany({ where: { id } });
      this.logger.warn(
        `Guest push ${id} dropped after ${failures} failures (${reason})`,
      );
      return;
    }
    this.logger.warn(`Guest push to ${id} failed (${reason})`);
    await this.prisma.guestPushSubscription.updateMany({
      where: { id },
      data: { failureCount: failures },
    });
  }

  /** Decrypt one row into a send target (memory only, one send); null if unusable. */
  static targetOf(sub: {
    endpoint: string;
    p256dh: string;
    auth: string;
  }): PushTarget | null {
    const endpoint = decryptField(sub.endpoint);
    const p256dh = decryptField(sub.p256dh);
    const auth = decryptField(sub.auth);
    if (!endpoint || !p256dh || !auth || !endpoint.startsWith('https://'))
      return null;
    return { channel: 'webpush', endpoint, p256dh, auth };
  }
}
