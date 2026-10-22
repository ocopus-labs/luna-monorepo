import { Injectable, Logger } from '@nestjs/common';
import {
  GUEST_WHATSAPP_TEMPLATES,
  deliverySettingsOf,
  guestNotifyAllows,
  guestSmsTemplateId,
  guestWhatsappTemplate,
  type GuestNotifyPrefs,
  type GuestSmsTemplateKey,
  type GuestWhatsappTemplateKey,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { NotificationService } from 'src/modules/notification';
import { normalizePhone } from 'src/lib/common/utils';
import { staffLocale, type ServerLocale } from 'src/lib/i18n/locale';
import {
  WhatsappProvider,
  cleanTemplateParam,
  createWhatsappProvider,
} from 'src/lib/whatsapp';
import { guestSmsCopy } from './guest-copy';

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
  ) {}

  /**
   * After a rider link is issued (DeliveryService calls this, never awaited):
   * the URL is handed over in memory only. No event carries it (a socket
   * relay must never see the token), and nothing here logs it.
   */
  riderLinkIssued(businessId: string, deliveryId: string, url: string): void {
    this.sendRiderLink(businessId, deliveryId, url).catch((err: unknown) => {
      this.logger.warn(`Rider link SMS failed: ${(err as Error).message}`);
    });
  }

  /**
   * Text the driver their rider link (plan §4.9): `RIDER_SMS_ENABLE` + a DLT
   * template id + the business's "Send the rider link by SMS" setting + a
   * sendable driver phone. The history row keeps "[rider link]", never the
   * URL (only its hash is stored anywhere).
   */
  async sendRiderLink(
    businessId: string,
    deliveryId: string,
    url: string,
  ): Promise<FlaggedSendResult> {
    const templateId = guestSmsTemplateId('rider_link', this.env);
    if (!templateId) return 'off';
    const delivery = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, restaurantId: businessId },
      select: {
        driver: { select: { phone: true } },
        restaurant: { select: { name: true, settings: true, status: true } },
      },
    });
    if (
      !delivery?.restaurant ||
      ['deleted', 'suspended'].includes(delivery.restaurant.status)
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
    // The rider page follows the device language; a text goes in the business's staff language.
    const locale = staffLocale(null, settings);
    const body = guestSmsCopy(locale).riderLink(delivery.restaurant.name, url);
    await this.notifications.sendSms(businessId, phone, body, undefined, {
      logBody: body.replace(url, '[rider link]'),
      dltTemplateId: templateId,
    });
    return 'sent';
  }

  /**
   * A booking text (CX11 calls this): `BOOKING_SMS_ENABLE` + the template's
   * DLT id + the guest's own switch. Built now so the flag and its keys exist
   * and are tested before bookings ship.
   */
  async sendBookingSms(
    key: Extract<GuestSmsTemplateKey, `booking_${string}`>,
    p: {
      businessId: string;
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
    const t = guestSmsCopy(p.locale);
    const body =
      key === 'booking_requested'
        ? t.bookingRequested(p.businessName, p.when, p.url)
        : key === 'booking_confirmed'
          ? t.bookingConfirmed(p.businessName, p.when, p.url)
          : t.bookingCancelled(p.businessName, p.when);
    await this.notifications.sendSms(p.businessId, phone, body, undefined, {
      logBody: p.url ? body.replace(p.url, '[booking link]') : body,
      dltTemplateId: templateId,
    });
    return 'sent';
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
