import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  formatAlterationNumber,
  guestSmsTemplateId,
  type GuestNotifyPrefs,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { MailService } from 'src/modules/mail';
import {
  NotificationService,
  SmsComposerRegistry,
  type SmsComposeResult,
  type SmsJobData,
} from 'src/modules/notification';
import { GuestChannelsService } from 'src/modules/guest-notify';
import { normalizePhone } from 'src/lib/common/utils';
import { decryptField } from 'src/lib/crypto';
import { guestLocale, type ServerLocale } from 'src/lib/i18n/locale';
import { alterationNoticeCopy } from './alteration-copy';

type Env = Readonly<Record<string, string | undefined>>;

/**
 * How a ready notice went, stored on the ticket (`notify_result`): the
 * channels it went by (`sms`, `whatsapp`, `email`, joined with `+`), or why
 * nothing went. Never a number or an address.
 */
export type AlterationNotifyResult = string;

const BLOCKED_BUSINESS = ['deleted', 'suspended'];

interface Recipient {
  businessName: string;
  ticket: string;
  locale: ServerLocale;
  phone: string | null;
  email: string | null;
  /** Channels the customer unsubscribed from (any purpose). */
  optedOut: Set<string>;
}

/** One ready notice being sent: who to, and the channels that threw. */
interface NoticeSend {
  readonly businessId: string;
  readonly ticketId: string;
  readonly target: Recipient;
  readonly failed: string[];
}

/** There is a number and the customer didn't unsubscribe this channel. */
const phoneAllows = (target: Recipient, channel: 'whatsapp' | 'sms') =>
  target.phone !== null && !target.optedOut.has(channel);

const phoneOptedOut = (target: Recipient): boolean =>
  !target.phone ||
  (target.optedOut.has('sms') && target.optedOut.has('whatsapp'));

const emailOptedOut = (target: Recipient): boolean =>
  !target.email || target.optedOut.has('email');

/** Why nothing went when no channel threw. */
function nothingSentReason(target: Recipient): AlterationNotifyResult {
  if (!target.phone && !target.email) return 'no-contact';
  return phoneOptedOut(target) && emailOptedOut(target) ? 'opted-out' : 'off';
}

interface TicketGate {
  status: string;
  notifyCustomer: boolean;
  customerId: string | null;
}

/** The ticket when a notice may go (ready, wanted, with a customer), else why not. */
function readyTicket<T extends TicketGate>(
  ticket: T | null,
): (T & { customerId: string }) | AlterationNotifyResult {
  if (!ticket || ticket.status !== 'ready') return 'not-ready';
  if (!ticket.notifyCustomer) return 'declined';
  if (!ticket.customerId) return 'no-customer';
  return ticket;
}

/** Not missing, deleted or suspended. */
function openBusiness<B extends { status: string }>(
  business: B | null,
): business is B {
  return !!business && !BLOCKED_BUSINESS.includes(business.status);
}

/** The customer's number and address, opened only to send. */
function openContact(customer: {
  phone: string | null;
  email: string | null;
}): {
  phone: string | null;
  email: string | null;
} {
  // Opened only to send (sealed at rest in the Customer path).
  const phone = normalizePhone(openSealed(customer.phone));
  return { phone, email: asEmail(openSealed(customer.email)) };
}

const openSealed = (v: string | null): string | null =>
  v ? decryptField(v) : null;

const asEmail = (v: string | null): string | null =>
  v?.includes('@') ? v : null;

/** The number a queued SMS goes to, or why it shouldn't go. */
function smsTo(target: Recipient): { to: string } | { skip: string } {
  if (!target.phone) return { skip: 'no-phone' };
  return target.optedOut.has('sms') ? { skip: 'prefs' } : { to: target.phone };
}

/** Not missing, erased or merged away. */
function usableCustomer<C extends { status: string; erasedAt: Date | null }>(
  customer: C | null,
): customer is C {
  if (!customer || customer.erasedAt) return false;
  return customer.status === 'active';
}

/**
 * RX-49: tells the customer their alteration is ready (the ticket moved to
 * `ready`), by the channels this deployment has switched on:
 *
 * - **WhatsApp** utility template `alteration_ready` (`WHATSAPP_GUEST_ENABLE`
 *   + the approved template name), through `GuestChannelsService`;
 * - else an **SMS** on the DLT template (`ALTERATION_SMS_ENABLE` + its
 *   registered id), queued with ids only and rebuilt at send time
 *   ({@link composeSms}): the number never sits in Redis;
 * - and an **email** when the customer has an address (`MAIL_DELIVERY=off`
 *   suppresses it like every other send).
 *
 * Consent: only when the customer agreed at the counter (`notify_customer`),
 * never to an erased or merged record, and never on a channel the customer
 * unsubscribed from (a `customer_consents` row in state `unsubscribed`). It
 * is a service message about their own garment, not marketing, so a
 * withdrawn marketing consent alone doesn't stop it. Never throws: the move
 * to ready stands whatever happens here.
 */
@Injectable()
export class AlterationNotifierService {
  private readonly logger = new Logger(AlterationNotifierService.name);
  /** The flags and template ids are read per send (specs replace this). */
  env: Env = process.env;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly mail: MailService,
    @Optional() private readonly channels?: GuestChannelsService,
    @Optional() smsComposers?: SmsComposerRegistry,
  ) {
    smsComposers?.register(['alteration_ready'], (job) => this.composeSms(job));
  }

  /**
   * Send the ready notice for a ticket and record how it went. Call after
   * the move to `ready` committed (never inside its transaction).
   */
  async notifyReady(
    businessId: string,
    ticketId: string,
  ): Promise<AlterationNotifyResult> {
    let result: AlterationNotifyResult;
    try {
      result = await this.send(businessId, ticketId);
    } catch (err) {
      this.logger.warn(
        `Alteration ready notice failed: ${(err as Error).name}`,
      );
      result = 'failed';
    }
    try {
      await this.prisma.alterationTicket.updateMany({
        where: { id: ticketId, businessId },
        data: { notifiedAt: new Date(), notifyResult: result },
      });
    } catch (err) {
      this.logger.warn(
        `Alteration notice result not saved: ${(err as Error).name}`,
      );
    }
    return result;
  }

  private async send(
    businessId: string,
    ticketId: string,
  ): Promise<AlterationNotifyResult> {
    const target = await this.recipient(businessId, ticketId);
    if (typeof target === 'string') return target;
    /** Channels that threw: each is tried on its own, so one down never stops the next. */
    const send: NoticeSend = { businessId, ticketId, target, failed: [] };
    // Phone first, then email; each channel waits for the one before it.
    const phone = await this.sendPhone(send);
    const email = await this.sendEmail(send);
    const sent = [phone, email].filter((c): c is string => c !== null);
    if (sent.length) return sent.join('+');
    return send.failed.length ? 'failed' : nothingSentReason(target);
  }

  /** One phone message: WhatsApp when its template is live, else SMS. */
  private async sendPhone(send: NoticeSend): Promise<string | null> {
    return (await this.sendWhatsapp(send)) ?? this.sendSms(send);
  }

  /** `whatsapp` when the template message went, else null. */
  private async sendWhatsapp(send: NoticeSend): Promise<string | null> {
    const { target, failed } = send;
    if (!this.channels || !phoneAllows(target, 'whatsapp')) return null;
    const prefs: GuestNotifyPrefs | null = null;
    const r = await this.attempt(failed, 'whatsapp', () =>
      this.channels.sendWhatsapp('alteration_ready', {
        phone: target.phone,
        locale: target.locale,
        params: {
          business: target.businessName,
          ticketNumber: target.ticket,
        },
        prefs,
      }),
    );
    return r === 'sent' ? 'whatsapp' : null;
  }

  /** `sms` when the DLT message was queued, else null. */
  private async sendSms(send: NoticeSend): Promise<string | null> {
    const { businessId, ticketId, target, failed } = send;
    if (!phoneAllows(target, 'sms')) return null;
    const templateId = guestSmsTemplateId('alteration_ready', this.env);
    if (!templateId) return null;
    const queued = await this.attempt(failed, 'sms', () =>
      this.notifications.queueSms(businessId, {
        recipient: target.phone,
        logBody: alterationNoticeCopy(target.locale).sms(
          target.businessName,
          target.ticket,
        ),
        template: 'alteration_ready',
        refs: { ticketId },
        dltTemplateId: templateId,
      }),
    );
    return queued !== null ? 'sms' : null;
  }

  /** `email` (or `email-suppressed`) when the notice went, else null. */
  private async sendEmail(send: NoticeSend): Promise<string | null> {
    const { ticketId, target, failed } = send;
    if (!target.email || target.optedOut.has('email')) return null;
    const t = alterationNoticeCopy(target.locale);
    const r = await this.attempt(failed, 'email', () =>
      this.mail.sendGuestNotice(
        target.email,
        t.email(target.businessName, target.ticket),
        target.locale,
        {
          fromName: target.businessName,
          footerNote: t.because(target.businessName),
          idempotencyKey: `alteration-ready-${ticketId}`,
        },
      ),
    );
    if (!r) return null;
    return r.suppressed ? 'email-suppressed' : 'email';
  }

  /** Run one channel; a throw is logged (no details) and gives null. */
  private async attempt<T>(
    failed: string[],
    channel: string,
    fn: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await fn();
    } catch (err) {
      failed.push(channel);
      this.logger.warn(
        `Alteration ready ${channel} failed: ${(err as Error).name}`,
      );
      return null;
    }
  }

  /** The ticket's customer and words, or why nothing should go. */
  private async recipient(
    businessId: string,
    ticketId: string,
  ): Promise<Recipient | AlterationNotifyResult> {
    const ticket = await this.prisma.alterationTicket.findFirst({
      where: { id: ticketId, businessId },
      select: {
        ticketNumber: true,
        status: true,
        customerId: true,
        notifyCustomer: true,
        locale: true,
      },
    });
    const ready = readyTicket(ticket);
    if (typeof ready === 'string') return ready;
    const [business, customer, consents] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true, settings: true, status: true },
      }),
      this.prisma.customer.findFirst({
        where: { id: ready.customerId, businessId },
        select: { phone: true, email: true, status: true, erasedAt: true },
      }),
      this.prisma.customerConsent.findMany({
        where: {
          businessId,
          customerId: ready.customerId,
          state: 'unsubscribed',
        },
        select: { channel: true },
      }),
    ]);
    if (!openBusiness(business)) return 'business';
    if (!usableCustomer(customer)) return 'no-customer';
    return {
      businessName: business.name,
      ticket: formatAlterationNumber(ready.ticketNumber),
      locale: guestLocale(ready.locale, business.settings),
      ...openContact(customer),
      optedOut: new Set(consents.map((c) => c.channel)),
    };
  }

  /**
   * Send time for `alteration_ready`: the flag, the ticket (still ready,
   * still wanted) and the customer's number and opt-outs read again.
   */
  async composeSms(job: SmsJobData): Promise<SmsComposeResult> {
    if (!guestSmsTemplateId('alteration_ready', this.env))
      return { skip: 'off' };
    const ticketId = job.refs.ticketId;
    if (!ticketId) return { skip: 'bad-job' };
    const target = await this.recipient(job.businessId, ticketId);
    if (typeof target === 'string') return { skip: target };
    const to = smsTo(target);
    if ('skip' in to) return to;
    return {
      ...to,
      body: alterationNoticeCopy(target.locale).sms(
        target.businessName,
        target.ticket,
      ),
    };
  }
}
