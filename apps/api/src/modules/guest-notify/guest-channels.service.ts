import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  GUEST_WHATSAPP_TEMPLATES,
  deliverySettingsOf,
  guestNotifyAllows,
  resolveGuestNotifyPrefs,
  guestSmsTemplateId,
  guestWhatsappTemplate,
  type GuestNotifyPrefs,
  type GuestSmsTemplateKey,
  type GuestWhatsappTemplateKey,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  NotificationService,
  SmsComposerRegistry,
  type SmsComposeResult,
  type SmsJobData,
} from 'src/modules/notification';
import { normalizePhone } from 'src/lib/common/utils';
import {
  guestBookingUrl,
  riderLinkUrl,
} from 'src/lib/common/utils/frontend-url.util';
import { publicTimeZone } from 'src/lib/common/utils/public-time-zone.util';
import { isCiphertextEnvelope, openText, sealText } from 'src/lib/crypto';
import { hashRiderToken } from 'src/modules/delivery/delivery-tracking-rules';
import {
  guestLocale,
  staffLocale,
  type ServerLocale,
} from 'src/lib/i18n/locale';
import {
  WhatsappProvider,
  cleanTemplateParam,
  createWhatsappProvider,
} from 'src/lib/whatsapp';
import { bookingWhen, guestSmsCopy } from './guest-copy';

/** What a history row shows instead of a link (the link is a credential). */
const RIDER_LINK_PLACEHOLDER = '[rider link]';
const BOOKING_LINK_PLACEHOLDER = '[booking link]';
const BLOCKED_BUSINESS = ['deleted', 'suspended'];
type BookingSmsKey = Extract<GuestSmsTemplateKey, `booking_${string}`>;
const BOOKING_SMS_KEYS: readonly BookingSmsKey[] = [
  'booking_requested',
  'booking_confirmed',
  'booking_cancelled',
];

type Env = Readonly<Record<string, string | undefined>>;

/** Why a flagged text or WhatsApp message didn't go (counts and tests; never a number). */
export type FlaggedSendResult =
  | 'sent'
  | 'off'
  | 'setting-off'
  | 'prefs'
  | 'no-phone'
  | 'not-found'
  | 'failed';

/**
 * The guest channels that wait on someone else's approval (CX10, plan §10,
 * §19): SMS templates need DLT registration (`RIDER_SMS_ENABLE`,
 * `BOOKING_SMS_ENABLE`), WhatsApp utility templates need Meta's
 * (`WHATSAPP_GUEST_ENABLE`). Every one is **off** unless its env flag is `on`
 * **and** its template id/name is set (`@ocopus/domain` `guestSmsTemplateId`,
 * `guestWhatsappTemplate`); off means nothing is queued, logged with a
 * number, or paid for. `env` is injectable so the specs flip each switch.
 */
@Injectable()
export class GuestChannelsService {
  private readonly logger = new Logger(GuestChannelsService.name);
  private whatsappProvider: WhatsappProvider | null = null;
  /** The flags and template ids are read per send (specs replace this). */
  env: Env = process.env;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    @Optional() smsComposers?: SmsComposerRegistry,
  ) {
    // Send time: the SMS worker rebuilds these texts from ids (sms-job.ts).
    smsComposers?.register(['rider_link'], (job) => this.composeRiderLink(job));
    smsComposers?.register(BOOKING_SMS_KEYS, (job) =>
      this.composeBookingSms(job),
    );
  }

  /**
   * After a rider link is issued (DeliveryService calls this, never awaited):
   * the token is handed over in memory only. No event carries it (a socket
   * relay must never see the token), and nothing here logs it.
   */
  riderLinkIssued(businessId: string, deliveryId: string, token: string): void {
    this.sendRiderLink(businessId, deliveryId, token).catch((err: unknown) => {
      this.logger.warn(`Rider link SMS failed: ${(err as Error).message}`);
    });
  }

  /**
   * Text the driver their rider link (plan §4.9): `RIDER_SMS_ENABLE` + a DLT
   * template id + the business's "Send the rider link by SMS" setting + a
   * sendable driver phone. The history row keeps "[rider link]", never the
   * URL. Only the token's hash is stored on the delivery, so the job carries
   * the token sealed (`sealText`), never the URL or the number;
   * {@link composeRiderLink} builds the text at send time.
   */
  async sendRiderLink(
    businessId: string,
    deliveryId: string,
    token: string,
  ): Promise<FlaggedSendResult> {
    const templateId = guestSmsTemplateId('rider_link', this.env);
    if (!templateId) return 'off';
    const rider = await this.riderTarget(businessId, deliveryId);
    if (typeof rider === 'string') return rider;
    // Never queue the bearer token readable: without a field key (dev) the
    // seal is a no-op, so the text isn't sent at all.
    const sealedSecret = sealText(token, { untrusted: true });
    if (!sealedSecret || !isCiphertextEnvelope(sealedSecret)) {
      this.logger.warn('Rider link SMS not queued: no field encryption key');
      return 'failed';
    }
    await this.notifications.queueSms(businessId, {
      recipient: rider.phone,
      logBody: guestSmsCopy(rider.locale).riderLink(
        rider.businessName,
        RIDER_LINK_PLACEHOLDER,
      ),
      template: 'rider_link',
      refs: { deliveryId },
      sealedSecret,
      dltTemplateId: templateId,
    });
    return 'sent';
  }

  /** The driver's number and the business's words for a delivery, or why not. */
  private async riderTarget(
    businessId: string,
    deliveryId: string,
  ): Promise<
    | {
        phone: string;
        locale: ServerLocale;
        businessName: string;
        riderToken: string | null;
        riderTokenExpiresAt: Date | null;
      }
    | 'not-found'
    | 'setting-off'
    | 'no-phone'
  > {
    const delivery = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, restaurantId: businessId },
      select: {
        riderToken: true,
        riderTokenExpiresAt: true,
        driver: { select: { phone: true } },
        restaurant: { select: { name: true, settings: true, status: true } },
      },
    });
    if (
      !delivery?.restaurant ||
      BLOCKED_BUSINESS.includes(delivery.restaurant.status)
    )
      return 'not-found';
    const settings = delivery.restaurant.settings as {
      ordering?: { onlineOrdering?: { delivery?: unknown } };
    } | null;
    if (
      !deliverySettingsOf(settings?.ordering?.onlineOrdering?.delivery).riderSms
    )
      return 'setting-off';
    const phone = normalizePhone(delivery.driver?.phone);
    if (!phone) return 'no-phone';
    return {
      phone,
      // The rider page follows the device language; a text goes in the business's staff language.
      locale: staffLocale(null, settings),
      businessName: delivery.restaurant.name,
      riderToken: delivery.riderToken ?? null,
      riderTokenExpiresAt: delivery.riderTokenExpiresAt ?? null,
    };
  }

  /**
   * Send time for `rider_link`: the flag and the setting are read again, the
   * driver's number re-read, and the sealed token sent only while it is
   * still the delivery's live link (a re-share rotates it; an expired link
   * is not worth a text).
   */
  async composeRiderLink(job: SmsJobData): Promise<SmsComposeResult> {
    if (!guestSmsTemplateId('rider_link', this.env)) return { skip: 'off' };
    const deliveryId = job.refs.deliveryId;
    const token = openText(job.sealedSecret);
    if (!deliveryId || !token) return { skip: 'bad-job' };
    const rider = await this.riderTarget(job.restaurantId, deliveryId);
    if (typeof rider === 'string') return { skip: rider };
    if (rider.riderToken !== hashRiderToken(token)) return { skip: 'rotated' };
    if (!rider.riderTokenExpiresAt || rider.riderTokenExpiresAt <= new Date())
      return { skip: 'expired' };
    return {
      to: rider.phone,
      body: guestSmsCopy(rider.locale).riderLink(
        rider.businessName,
        riderLinkUrl(token),
      ),
    };
  }

  /**
   * A booking text (CX11 calls this from the guest-notify worker):
   * `BOOKING_SMS_ENABLE` + the template's DLT id + the guest's own switch.
   * The history row gets the words with "[booking link]"; the job carries
   * the booking id only, and {@link composeBookingSms} rebuilds the number,
   * the words and the link at send time.
   */
  async sendBookingSms(
    key: BookingSmsKey,
    p: {
      businessId: string;
      reservationId: string;
      businessName: string;
      phone: string | null | undefined;
      when: string;
      url: string;
      locale: ServerLocale;
      prefs: GuestNotifyPrefs | null;
    },
  ): Promise<FlaggedSendResult> {
    const templateId = guestSmsTemplateId(key, this.env);
    if (!templateId) return 'off';
    if (!guestNotifyAllows(p.prefs, 'bookings', 'sms')) return 'prefs';
    const phone = normalizePhone(p.phone);
    if (!phone) return 'no-phone';
    await this.notifications.queueSms(p.businessId, {
      recipient: phone,
      logBody: bookingSmsBody(
        key,
        p.locale,
        p.businessName,
        p.when,
        p.url ? BOOKING_LINK_PLACEHOLDER : '',
      ),
      template: key,
      refs: { reservationId: p.reservationId },
      dltTemplateId: templateId,
    });
    return 'sent';
  }

  /**
   * Send time for a booking text: the guest-notify worker's rules read
   * again now (an online booking with a link, not spam or cancelled by the
   * guest, an open business, the account's verified phone, no deletion
   * request, the account's switch).
   */
  async composeBookingSms(job: SmsJobData): Promise<SmsComposeResult> {
    const key = job.template as BookingSmsKey;
    if (!BOOKING_SMS_KEYS.includes(key)) return { skip: 'bad-job' };
    if (!guestSmsTemplateId(key, this.env)) return { skip: 'off' };
    const reservationId = job.refs.reservationId;
    if (!reservationId) return { skip: 'bad-job' };
    const booking = await this.prisma.reservation.findFirst({
      where: {
        id: reservationId,
        restaurantId: job.restaurantId,
        source: 'online',
      },
      select: {
        trackingToken: true,
        endCustomerId: true,
        locale: true,
        startsAt: true,
        cancelledBy: true,
        spamAt: true,
      },
    });
    if (!booking?.trackingToken || !booking.startsAt || !booking.endCustomerId)
      return { skip: 'no-booking' };
    if (
      key === 'booking_cancelled' &&
      (booking.spamAt || booking.cancelledBy === 'guest')
    )
      return { skip: 'no-booking' };
    const business = await this.prisma.restaurant.findUnique({
      where: { id: job.restaurantId },
      select: { name: true, settings: true, status: true, timezone: true },
    });
    if (!business || BLOCKED_BUSINESS.includes(business.status))
      return { skip: 'business' };
    const account = await this.prisma.endCustomer.findUnique({
      where: { id: booking.endCustomerId },
      select: {
        phoneNumber: true,
        phoneNumberVerified: true,
        deletionRequestedAt: true,
        notifyPrefs: true,
      },
    });
    if (!account) return { skip: 'no-phone' };
    if (
      !guestNotifyAllows(
        resolveGuestNotifyPrefs(account.notifyPrefs),
        'bookings',
        'sms',
      )
    )
      return { skip: 'prefs' };
    const phone =
      account.phoneNumberVerified && !account.deletionRequestedAt
        ? normalizePhone(account.phoneNumber)
        : null;
    if (!phone) return { skip: 'no-phone' };
    const locale = guestLocale(booking.locale, business.settings);
    const when = bookingWhen(
      booking.startsAt,
      publicTimeZone(business.timezone),
      locale,
    );
    return {
      to: phone,
      body: bookingSmsBody(
        key,
        locale,
        business.name,
        when,
        guestBookingUrl(booking.trackingToken),
      ),
    };
  }

  /**
   * A WhatsApp utility template to a guest (CX-L3 turns it on):
   * `WHATSAPP_GUEST_ENABLE` + the approved template name + the guest's own
   * order/booking switch (as SMS) + a configured provider.
   */
  async sendWhatsapp(
    key: GuestWhatsappTemplateKey,
    p: {
      phone: string | null | undefined;
      locale: ServerLocale;
      params: Readonly<Record<string, string>>;
      prefs: GuestNotifyPrefs | null;
    },
  ): Promise<FlaggedSendResult> {
    const template = guestWhatsappTemplate(key, this.env);
    if (!template) return 'off';
    const type = key.startsWith('booking_') ? 'bookings' : 'orders';
    if (!guestNotifyAllows(p.prefs, type, 'sms')) return 'prefs';
    const to = normalizePhone(p.phone);
    if (!to) return 'no-phone';
    this.whatsappProvider ??= createWhatsappProvider();
    if (!this.whatsappProvider.enabled) return 'off';
    const res = await this.whatsappProvider.sendTemplate({
      to,
      template,
      language: p.locale,
      bodyParams: GUEST_WHATSAPP_TEMPLATES[key].params.map((name: string) =>
        cleanTemplateParam(p.params[name] ?? ''),
      ),
    });
    if (!res.ok)
      this.logger.warn(
        `Guest WhatsApp ${key} not sent (${res.reason ?? 'error'})`,
      );
    return res.ok ? 'sent' : 'failed';
  }
}

/** A booking text's words in the guest's language. */
function bookingSmsBody(
  key: BookingSmsKey,
  locale: ServerLocale,
  businessName: string,
  when: string,
  url: string,
): string {
  const t = guestSmsCopy(locale);
  return key === 'booking_requested'
    ? t.bookingRequested(businessName, when, url)
    : key === 'booking_confirmed'
      ? t.bookingConfirmed(businessName, when, url)
      : t.bookingCancelled(businessName, when);
}
