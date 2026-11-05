import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  guestSmsTemplateFor,
  guestWhatsappTemplate,
  type DuesReminderChannel,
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
import { guestStatementUrl } from 'src/lib/common/utils/frontend-url.util';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import {
  decryptField,
  isCiphertextEnvelope,
  openText,
  sealText,
} from 'src/lib/crypto';
import { guestLocale, type ServerLocale } from 'src/lib/i18n/locale';
import { hashStatementToken, pastDueOf } from 'src/lib/receivables';
import {
  duesReminderCopy,
  formatDuesAmount,
  formatDuesDate,
  type DuesReminderParams,
} from './dues-reminder-copy';

type Env = Readonly<Record<string, string | undefined>>;

const BLOCKED_BUSINESS = ['deleted', 'suspended'];

/** The customer's contact, opened only to send (sealed at rest in the Customer path). */
export interface DuesRecipient {
  businessName: string;
  timeZone: string;
  locale: ServerLocale;
  phone: string | null;
  phoneLast4: string | null;
  email: string | null;
  /** Channels the customer unsubscribed from (any purpose). */
  optedOut: ReadonlySet<string>;
}

/** What a reminder says: the figures (from Receivables) and the link. */
export interface DuesMessage {
  reminderId: string;
  token: string;
  balance: string;
  overdue: string;
  currency: string;
  expiresAt: Date;
}

export interface DuesSendOutcome {
  /** Channels that took it. */
  channels: DuesReminderChannel[];
  /** Email delivery is off here (counts as sent for the log, marked suppressed). */
  suppressed: boolean;
  /** Channels that threw. */
  failed: DuesReminderChannel[];
}

/** One reminder's send, as each channel needs it. */
interface ChannelJob {
  businessId: string;
  target: DuesRecipient;
  m: DuesMessage;
  p: DuesReminderParams;
}

/** A channel the business chose, with a contact on file the customer didn't unsubscribe. */
function reachable(
  target: DuesRecipient,
  wanted: readonly DuesReminderChannel[],
  channel: DuesReminderChannel,
  contact: string | null,
): boolean {
  if (!wanted.includes(channel) || !contact) return false;
  return !target.optedOut.has(channel);
}

function activeCustomer(
  c: { erasedAt: Date | null; status: string } | null,
): boolean {
  if (!c || c.erasedAt) return false;
  return c.status === 'active';
}

const openSealed = (v: string | null): string | null =>
  v ? decryptField(v) : null;
const asEmail = (v: string | null): string | null =>
  v?.includes('@') ? v.trim() : null;

/** `•••• 3210`: the masked phone hint staff see (never more). */
export const phoneHint = (last4: string | null): string =>
  last4 ? `•••• ${last4}` : '';

/**
 * RX-69: sends one dues reminder by the channels this deployment has
 * switched on and the business chose:
 *
 * - **WhatsApp** utility template `dues_reminder` (`WHATSAPP_GUEST_ENABLE` +
 *   the approved template name, needs Meta approval), else
 * - **SMS** on the DLT template (`DUES_SMS_ENABLE` + its registered id; a
 *   Hindi or Marathi text only with its own id, else English), queued with
 *   ids and the sealed token only and rebuilt at send time
 *   ({@link composeSms}): neither the number nor the link sits in Redis;
 * - **email** to the address on file (`MAIL_DELIVERY=off` suppresses it).
 *
 * Never on a channel the customer unsubscribed from. A reminder about their
 * own account is a service message, so a withdrawn marketing consent alone
 * doesn't stop it. Logs carry error names only: never a number, address or
 * link.
 */
@Injectable()
export class DuesReminderSender {
  private readonly logger = new Logger(DuesReminderSender.name);
  /** The flags and template ids are read per send (specs replace this). */
  env: Env = process.env;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    @Optional() private readonly notifications?: NotificationService,
    @Optional() private readonly channels?: GuestChannelsService,
    @Optional() smsComposers?: SmsComposerRegistry,
  ) {
    smsComposers?.register(['dues_reminder'], (job) => this.composeSms(job));
  }

  /** Whether this deployment can send on a channel at all (for settings and preview). */
  channelAvailable(
    channel: DuesReminderChannel,
    locale: ServerLocale = 'en',
  ): boolean {
    if (channel === 'email') return true;
    if (channel === 'sms')
      return (
        !!this.notifications &&
        !!guestSmsTemplateFor('dues_reminder', locale, this.env)
      );
    return (
      !!this.channels && !!guestWhatsappTemplate('dues_reminder', this.env)
    );
  }

  /** The customer's contact and the business's words, or null when nothing may go. */
  async recipient(
    businessId: string,
    customerId: string,
  ): Promise<DuesRecipient | null> {
    const [business, customer, consents] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true, settings: true, status: true, timezone: true },
      }),
      this.prisma.customer.findFirst({
        where: { id: customerId, businessId },
        select: {
          phone: true,
          email: true,
          phoneLast4: true,
          status: true,
          erasedAt: true,
        },
      }),
      this.prisma.customerConsent.findMany({
        where: { businessId, customerId, state: 'unsubscribed' },
        select: { channel: true },
      }),
    ]);
    if (!business || BLOCKED_BUSINESS.includes(business.status)) return null;
    if (!activeCustomer(customer)) return null;
    return {
      businessName: business.name,
      timeZone: business.timezone || 'Asia/Kolkata',
      locale: guestLocale(null, business.settings),
      // Opened only to send; never logged, returned or audited.
      phone: normalizePhone(openSealed(customer.phone)),
      phoneLast4: customer.phoneLast4 ?? null,
      email: asEmail(openSealed(customer.email)),
      optedOut: new Set(consents.map((c) => c.channel)),
    };
  }

  /**
   * Where a reminder would go on these channels, with masked hints only
   * (the preview): one phone message (WhatsApp else SMS) and the email.
   */
  routes(
    target: DuesRecipient,
    wanted: readonly DuesReminderChannel[],
  ): Array<{ channel: DuesReminderChannel; to: string }> {
    const out: Array<{ channel: DuesReminderChannel; to: string }> = [];
    const phoneChannel = (['whatsapp', 'sms'] as const).find((c) =>
      this.phoneRoutable(target, wanted, c),
    );
    if (phoneChannel)
      out.push({ channel: phoneChannel, to: phoneHint(target.phoneLast4) });
    if (reachable(target, wanted, 'email', target.email))
      out.push({ channel: 'email', to: maskEmail(target.email) });
    return out;
  }

  /** A phone channel that is chosen, switched on here, with a number and no opt-out. */
  private phoneRoutable(
    target: DuesRecipient,
    wanted: readonly DuesReminderChannel[],
    channel: 'sms' | 'whatsapp',
  ): boolean {
    if (!this.channelAvailable(channel, target.locale)) return false;
    return reachable(target, wanted, channel, target.phone);
  }

  /** The words for a reminder (the preview passes a placeholder link). */
  params(
    target: DuesRecipient,
    m: Pick<DuesMessage, 'balance' | 'overdue' | 'currency' | 'expiresAt'>,
    url: string,
  ): DuesReminderParams {
    return {
      business: target.businessName,
      amount: formatDuesAmount(m.balance, m.currency),
      overdue: formatDuesAmount(pastDueOf(m.overdue, m.balance), m.currency),
      url,
      expires: formatDuesDate(m.expiresAt, target.timeZone),
    };
  }

  /** Send one reminder; each channel is tried on its own, so one down never stops the next. */
  async send(
    businessId: string,
    target: DuesRecipient,
    wanted: readonly DuesReminderChannel[],
    m: DuesMessage,
  ): Promise<DuesSendOutcome> {
    const out: DuesSendOutcome = {
      channels: [],
      suppressed: false,
      failed: [],
    };
    const url = guestStatementUrl(m.token);
    const p = this.params(target, m, url);
    const job: ChannelJob = { businessId, target, m, p };
    for (const route of this.routes(target, wanted)) {
      const went = await this.attempt(out, route.channel, () =>
        this.sendOn(route.channel, job),
      );
      if (route.channel !== 'whatsapp' || went) continue;
      // WhatsApp didn't take it (off, skipped or failed): the text goes
      // instead when SMS is chosen and registered here.
      if (this.phoneRoutable(target, wanted, 'sms'))
        await this.attempt(out, 'sms', () =>
          this.queueSms(businessId, target, m),
        );
    }
    return out;
  }

  /** Run one channel, recording what went or that it threw (error name only). */
  private async attempt(
    out: DuesSendOutcome,
    channel: DuesReminderChannel,
    fn: () => Promise<boolean | 'suppressed'>,
  ): Promise<boolean> {
    try {
      const went = await fn();
      if (went === 'suppressed') out.suppressed = true;
      if (went) out.channels.push(channel);
      return !!went;
    } catch (err) {
      out.failed.push(channel);
      this.logger.warn(
        `Dues reminder ${channel} failed: ${(err as Error).name}`,
      );
      return false;
    }
  }

  private async sendOn(
    channel: DuesReminderChannel,
    { businessId, target, m, p }: ChannelJob,
  ): Promise<boolean | 'suppressed'> {
    if (channel === 'email') return this.sendEmail(target, m, p);
    if (channel === 'whatsapp') return this.sendWhatsapp(target, p);
    return this.queueSms(businessId, target, m);
  }

  private async sendEmail(
    target: DuesRecipient,
    m: DuesMessage,
    p: DuesReminderParams,
  ): Promise<boolean | 'suppressed'> {
    const t = duesReminderCopy(target.locale);
    const r = await this.mail.sendGuestNotice(
      target.email ?? '',
      t.email(p),
      target.locale,
      {
        fromName: target.businessName,
        footerNote: t.because(target.businessName),
        idempotencyKey: `dues-reminder-${m.reminderId}`,
      },
    );
    if (!r.success)
      throw Object.assign(new Error('email'), { name: 'MailSendFailed' });
    return r.suppressed ? 'suppressed' : true;
  }

  private async sendWhatsapp(
    target: DuesRecipient,
    p: DuesReminderParams,
  ): Promise<boolean> {
    if (!this.channels) return false;
    const r = await this.channels.sendWhatsapp('dues_reminder', {
      phone: target.phone,
      locale: target.locale,
      params: { business: p.business, amount: p.amount, statementUrl: p.url },
      prefs: null,
    });
    if (r === 'failed')
      throw Object.assign(new Error('whatsapp'), {
        name: 'WhatsappSendFailed',
      });
    return r === 'sent';
  }

  /**
   * Queue the DLT text with ids and the sealed token only. Without a field
   * key (dev) the seal is a no-op, so the text isn't queued at all.
   */
  private async queueSms(
    businessId: string,
    target: DuesRecipient,
    m: DuesMessage,
  ): Promise<boolean> {
    const tpl = guestSmsTemplateFor('dues_reminder', target.locale, this.env);
    if (!tpl || !this.notifications) return false;
    if (!target.phone) return false;
    const sealedSecret = sealText(m.token, { untrusted: true });
    if (!sealedSecret || !isCiphertextEnvelope(sealedSecret)) {
      this.logger.warn('Dues reminder SMS not queued: no field encryption key');
      return false;
    }
    const locale = tpl.locale as ServerLocale;
    await this.notifications.queueSms(businessId, {
      recipient: target.phone,
      logBody: duesReminderCopy(locale).sms(
        this.params(target, m, '[statement link]'),
      ),
      template: 'dues_reminder',
      refs: { reminderId: m.reminderId },
      sealedSecret,
      dltTemplateId: tpl.id,
    });
    return true;
  }

  /**
   * Send time for `dues_reminder`: the flag read again, the reminder's link
   * still live and the token still its own (a newer reminder replaces it),
   * the customer's number and opt-outs re-read. The text quotes the
   * figures stored when the reminder was claimed (seconds earlier); if the
   * customer paid in between, the link answers 404 (cleared) on opening.
   */
  async composeSms(job: SmsJobData): Promise<SmsComposeResult> {
    const reminderId = job.refs.reminderId;
    const token = openText(job.sealedSecret);
    if (!reminderId || !token) return { skip: 'bad-job' };
    const live = await this.liveReminder(job.businessId, reminderId, token);
    if (live.skip) return { skip: live.skip };
    const { reminder, link } = live;
    const target = await this.recipient(job.businessId, reminder.customerId);
    if (!target) return { skip: 'no-customer' };
    const tpl = guestSmsTemplateFor('dues_reminder', target.locale, this.env);
    const skip = smsSkip(target, !!tpl);
    if (skip) return { skip };
    const m = {
      balance: reminder.balance.toFixed(2),
      overdue: reminder.overdue.toFixed(2),
      currency: reminder.currency,
      expiresAt: link.expiresAt,
    };
    return {
      to: target.phone,
      body: duesReminderCopy(tpl.locale as ServerLocale).sms(
        this.params(target, m, guestStatementUrl(token)),
      ),
    };
  }

  /** The reminder and its link, while the link is live and the token still its own. */
  private async liveReminder(
    businessId: string,
    reminderId: string,
    token: string,
  ) {
    const reminder = await this.prisma.receivableReminder.findFirst({
      where: { id: reminderId, businessId },
      select: {
        customerId: true,
        linkId: true,
        balance: true,
        overdue: true,
        currency: true,
      },
    });
    if (!reminder?.linkId) return { skip: 'not-found' } as const;
    const link = await this.prisma.customerStatementLink.findFirst({
      where: { id: reminder.linkId, businessId },
      select: { tokenHash: true, revokedAt: true, expiresAt: true },
    });
    if (!link || link.tokenHash !== hashStatementToken(token))
      return { skip: 'rotated' } as const;
    if (link.revokedAt || link.expiresAt <= new Date())
      return { skip: 'expired' } as const;
    return { reminder, link };
  }
}

/** What the send-time SMS needs, re-read: the template, a number and no opt-out. */
function smsSkip(target: DuesRecipient, templateOn: boolean): string | null {
  if (!templateOn) return 'off';
  if (!target.phone) return 'no-phone';
  return target.optedOut.has('sms') ? 'prefs' : null;
}
