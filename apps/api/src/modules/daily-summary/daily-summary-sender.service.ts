import { EMAIL_COPY } from 'src/lib/i18n/email-copy';
import { pick, type ServerLocale } from 'src/lib/i18n/locale';
import { loadStaffLocales } from 'src/lib/i18n/recipients';
import { whatsappTemplateLocales } from './daily-summary-copy';
import {
  BadGatewayException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  dailySummaryPushKey,
  emitDailySummaryReady,
} from 'src/lib/events/push.events';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import {
  DAILY_SUMMARY_LIMITS,
  WHATSAPP_TEMPLATES,
  canReceiveDailySummary,
  dailySummarySettingsOf,
  featureGranted,
  type DailySummarySkipReason,
  type NotificationChannel,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MailService } from 'src/modules/mail/mail.service';
import { decryptField } from 'src/lib/crypto';
import { tenantJobKeys } from 'src/lib/queues/job-business-id';
import { resolveBusinessMembership } from 'src/lib/common/utils/business-membership.util';
import {
  formatDateOnlyInTz,
  wallClockStringToUtc,
} from 'src/lib/common/utils/date.util';
import {
  WhatsappProvider,
  maskRecipientAddress,
  readWhatsappConfig,
  type WhatsappFailureReason,
} from 'src/lib/whatsapp';
import {
  DailySummaryDataService,
  shiftDay,
  type SummaryBusiness,
} from './daily-summary-data.service';
import {
  SUMMARY_PAUSED_TEMPLATE_BODY,
  buildDailySummary,
  renderTemplate,
  type DailySummaryMessage,
} from './daily-summary.builder';

export const WHATSAPP_SEND_QUEUE = 'whatsapp-send';

/** One recipient's summary for one day; the message is rendered once per business. */
export interface DailySummaryJobData {
  deliveryId: string;
  businessId: string;
  /** @deprecated Same value as `businessId`; read `businessId`. TODO(FND-3): remove. */
  restaurantId?: string;
  businessName: string;
  /** The plan included WhatsApp when it was queued. */
  whatsappAllowed: boolean;
  /** In the recipient's language (i18n PR 5): the email, and WhatsApp when approved. */
  message: DailySummaryMessage;
  /**
   * The English message for WhatsApp, when the recipient's language has no
   * Meta-approved template yet (`WHATSAPP_TEMPLATE_LANGUAGES`).
   */
  whatsappMessage?: DailySummaryMessage;
}

export interface PausedNoticeJobData {
  recipientId: string;
  businessId: string;
  /** @deprecated Same value as `businessId`; read `businessId`. TODO(FND-3): remove. */
  restaurantId?: string;
  businessName: string;
}

/** A retryable WhatsApp failure: BullMQ retries the job (3 tries, backoff). */
export class RetryableSendError extends Error {
  constructor(readonly reason: WhatsappFailureReason) {
    super(`retryable WhatsApp failure: ${reason}`);
    this.name = 'RetryableSendError';
  }
}

export type DeliveryOutcome =
  | { status: 'sent'; channel: NotificationChannel; fallback: string | null }
  | { status: 'skipped'; reason: DailySummarySkipReason }
  | { status: 'failed'; reason: string };

interface EnqueueResult {
  queued: number;
  skipped: number;
  deferred: boolean;
}

/**
 * Sends the owner's daily summary (WA-06). The scheduler hands it a
 * business and a day; it renders the message once (`DailySummaryBuilder`),
 * writes one `daily_summary_deliveries` row per active recipient
 * (`ds:<recipientId>:<day>`, so a re-run never sends twice) and queues one
 * `whatsapp-send` job each. At send time every recipient is checked again:
 * still an active member, still MANAGER+ or ACCOUNTANT (D-WA-3), still not
 * stopped. A demoted or removed member is skipped and gets nothing.
 *
 * WhatsApp needs the plan (`daily-summary`, Starter and up) and a
 * configured sender. Otherwise, and when WhatsApp fails for good (not a
 * WhatsApp number, template trouble, the day's messaging limit, three
 * failed tries), the same summary goes by email to the member's account
 * address that day (R1, R8). Email recipients always get email.
 */
@Injectable()
export class DailySummarySenderService {
  private readonly logger = new Logger(DailySummarySenderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly data: DailySummaryDataService,
    private readonly whatsapp: WhatsappProvider,
    private readonly mail: MailService,
    @InjectQueue(WHATSAPP_SEND_QUEUE) private readonly queue: Queue,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  static dashboardPath(b: Pick<SummaryBusiness, 'type' | 'slug'>): string {
    return `${b.type}/${b.slug}/dashboard`;
  }

  private origin(): string {
    return readWhatsappConfig().dashboardUrl;
  }

  /** The rendered message for a day (null: a closed weekday, nothing sent). */
  async render(
    b: SummaryBusiness,
    day: string,
    now = new Date(),
    opts: { ignoreClosedDay?: boolean; locale?: ServerLocale } = {},
  ): Promise<DailySummaryMessage | null> {
    return (await this.renderIn(b, day, now, opts))(opts.locale ?? 'en');
  }

  /**
   * Reads the day's figures once and returns a renderer per language, so
   * every recipient gets the same figures in their own words (i18n PR 5).
   */
  async renderIn(
    b: SummaryBusiness,
    day: string,
    now = new Date(),
    opts: { ignoreClosedDay?: boolean } = {},
  ): Promise<(locale: ServerLocale) => DailySummaryMessage | null> {
    const settings = dailySummarySettingsOf(b.settings);
    const figures = await this.data.figures(b, day, settings.sections, now);
    if (opts.ignoreClosedDay) figures.closedDay = false;
    const cache = new Map<ServerLocale, DailySummaryMessage | null>();
    return (locale) => {
      if (!cache.has(locale)) {
        cache.set(
          locale,
          buildDailySummary(
            figures,
            DailySummarySenderService.dashboardPath(b),
            locale,
          ),
        );
      }
      return cache.get(locale) ?? null;
    };
  }

  /** A member's message language here (their choice → business default → en). */
  async localeFor(userId: string, businessId: string): Promise<ServerLocale> {
    return (
      (await loadStaffLocales(this.prisma, [userId], businessId)).get(userId) ??
      'en'
    );
  }

  /** The email rendering of a message (send and preview share it). */
  emailFor(
    b: { name: string },
    message: DailySummaryMessage,
    fallbackNote?: string,
  ) {
    const origin = this.origin();
    return {
      lang: message.locale ?? 'en',
      businessName: b.name,
      dayLabel: message.dayLabel,
      subject: message.subject,
      quiet: message.kind === 'quiet',
      lines: message.lines.map((l) => ({ label: l.label, value: l.value })),
      dashboardUrl: `${origin}/${message.dashboardPath}`,
      stopUrl: `${origin}/dashboard/notifications`,
      ...(fallbackNote && { fallbackNote }),
    };
  }

  // ── Scheduling one business ───────────────────────────────────────────

  /**
   * Queue `day`'s summary for every active recipient that has no row for it
   * yet. Waits (deferred) while the rollup hasn't computed the closed day,
   * until `sendAt` + 30 min; after that the figures are read live.
   */
  async enqueueBusiness(
    b: SummaryBusiness,
    day: string,
    now = new Date(),
  ): Promise<EnqueueResult> {
    const settings = dailySummarySettingsOf(b.settings);
    const result: EnqueueResult = { queued: 0, skipped: 0, deferred: false };
    if (!settings.enabled) return result;

    const recipients = await this.prisma.notificationRecipient.findMany({
      where: {
        businessId: b.id,
        status: 'active',
        NOT: {
          deliveries: {
            some: {
              businessDay: new Date(`${day}T00:00:00Z`),
              kind: 'scheduled',
            },
          },
        },
      },
      select: { id: true, userId: true, channel: true },
    });
    if (recipients.length === 0) {
      // No WhatsApp/email recipient left for the day: owners with push on
      // still get E7 when the summary renders (native-apps-brief §6.5).
      return this.pushOnlySummary(b, day, settings, now, result);
    }

    if (await this.waitForRollup(b, day, settings, now)) {
      return { ...result, deferred: true };
    }

    const renderFor = await this.renderIn(b, day, now);
    const message = renderFor('en');
    // Each recipient's language: their choice → the business default → en.
    const locales = await loadStaffLocales(
      this.prisma,
      recipients.map((r) => r.userId),
      b.id,
    );
    const approved = whatsappTemplateLocales();
    const recipientOf = new Map(recipients.map((r) => [r.id, r]));
    const whatsappAllowed = featureGranted(b.tier, 'daily-summary');
    const emailUsers = new Set(
      recipients.filter((r) => r.channel === 'email').map((r) => r.userId),
    );
    const rows: {
      id: string;
      recipientId: string;
      channel: string;
      status: 'queued' | 'skipped';
      error: string | null;
    }[] = [];
    for (const r of recipients) {
      const role = await this.roleOf(b.id, r.userId);
      let skip: DailySummarySkipReason | null = null;
      if (!canReceiveDailySummary(role)) skip = 'role';
      else if (!message) skip = 'closed_day';
      // The email copy already goes to this member: don't send it twice.
      else if (
        r.channel === 'whatsapp' &&
        !whatsappAllowed &&
        emailUsers.has(r.userId)
      )
        skip = 'plan';
      rows.push({
        id: randomUUID(),
        recipientId: r.id,
        channel: r.channel,
        status: skip ? 'skipped' : 'queued',
        error: skip,
      });
    }
    await this.prisma.dailySummaryDelivery.createMany({
      data: rows.map((row) => ({
        id: row.id,
        businessId: b.id,
        recipientId: row.recipientId,
        businessDay: new Date(`${day}T00:00:00Z`),
        kind: 'scheduled',
        dedupeKey: `ds:${row.recipientId}:${day}`,
        channel: row.channel,
        status: row.status,
        error: row.error,
      })),
      skipDuplicates: true,
    });
    // Only rows this run actually wrote are queued (a concurrent run's rows aren't).
    const written = await this.prisma.dailySummaryDelivery.findMany({
      where: { id: { in: rows.map((r) => r.id) }, businessId: b.id },
      select: { id: true, recipientId: true, status: true },
    });
    for (const w of written) {
      if (w.status !== 'queued' || !message) {
        result.skipped += 1;
        continue;
      }
      const r = recipientOf.get(w.recipientId);
      const locale: ServerLocale = r ? (locales.get(r.userId) ?? 'en') : 'en';
      const own = renderFor(locale) ?? message;
      await this.queue.add(
        'daily-summary',
        {
          deliveryId: w.id,
          ...tenantJobKeys(b.id),
          businessName: b.name,
          whatsappAllowed,
          message: own,
          ...(r?.channel === 'whatsapp' &&
            !approved.has(locale) && { whatsappMessage: message }),
        } satisfies DailySummaryJobData,
        { jobId: `ds:${w.recipientId}:${day}` },
      );
      result.queued += 1;
    }
    if (!whatsappAllowed) await this.pausedNoticeOnce(b);
    else await this.clearPausedNotice(b);
    // E7 push ("Yesterday's summary is ready", no figures), after this run's
    // delivery rows exist. The fan-out dedupes per business day, so a later
    // run for the same day can't send it twice.
    if (message) emitDailySummaryReady(this.events, b.id, day);
    return result;
  }

  /** True while the closed day isn't rolled up and the grace hasn't run out. */
  private async waitForRollup(
    b: SummaryBusiness,
    day: string,
    settings: ReturnType<typeof dailySummarySettingsOf>,
    now: Date,
  ): Promise<boolean> {
    if (await this.data.isDayRolledUp(b, day, now)) return false;
    const sendAt = wallClockStringToUtc(
      shiftDay(day, 1),
      settings.sendAt,
      b.timeZone,
    );
    return (
      now.getTime() < sendAt.getTime() + DAILY_SUMMARY_LIMITS.lateRollupGraceMs
    );
  }

  /**
   * E7 for a business without (remaining) summary recipients: only when a
   * device has this business's alerts on and the day's push hasn't gone
   * yet, so the scheduler's repeated runs don't re-render the day.
   */
  private async pushOnlySummary(
    b: SummaryBusiness,
    day: string,
    settings: ReturnType<typeof dailySummarySettingsOf>,
    now: Date,
    result: EnqueueResult,
  ): Promise<EnqueueResult> {
    const devices = await this.prisma.pushSubscriptionBusiness.count({
      where: { businessId: b.id, enabled: true },
    });
    if (devices === 0) return result;
    const sent = await this.prisma.notificationLog.findFirst({
      where: {
        businessId: b.id,
        type: 'push',
        metadata: { path: ['dedupe'], equals: dailySummaryPushKey(b.id, day) },
      },
      select: { id: true },
    });
    if (sent) return result;
    if (await this.waitForRollup(b, day, settings, now)) {
      return { ...result, deferred: true };
    }
    const message = await this.render(b, day, now);
    if (message) emitDailySummaryReady(this.events, b.id, day);
    return result;
  }

  // ── The send (queue worker and "send me a test") ──────────────────────

  /**
   * Send one delivery row. Throws `RetryableSendError` while BullMQ has
   * tries left; on the last try (or a permanent failure) it falls back to
   * email. Idempotent: a row that left `queued` is not sent again.
   */
  async deliver(
    job: DailySummaryJobData,
    attempt: { made: number; max: number } = { made: 0, max: 1 },
  ): Promise<DeliveryOutcome> {
    const d = await this.prisma.dailySummaryDelivery.findFirst({
      // The recipient must be this business's too: the figures are its.
      where: {
        id: job.deliveryId,
        businessId: job.businessId,
        recipient: { businessId: job.businessId },
      },
      include: { recipient: true },
    });
    if (!d) return { status: 'failed', reason: 'missing' };
    if (d.status !== 'queued') {
      return d.status === 'skipped'
        ? {
            status: 'skipped',
            reason: (d.error ?? 'disabled') as DailySummarySkipReason,
          }
        : {
            status: 'sent',
            channel: d.channel as NotificationChannel,
            fallback: null,
          };
    }
    const r = d.recipient;
    if (r.status !== 'active')
      return this.skip(d.businessId, d.id, 'stopped');
    // The hard rule: money figures only to MANAGER+ / ACCOUNTANT, checked now.
    const role = await this.roleOf(r.businessId, r.userId);
    if (!canReceiveDailySummary(role)) {
      // Left the business (or banned): the entry stops for good. Demoted:
      // skipped, so a later promotion picks it up again.
      if (role === null) {
        await this.prisma.notificationRecipient.updateMany({
          where: { id: r.id, businessId: d.businessId, status: 'active' },
          data: {
            status: 'stopped',
            stoppedAt: new Date(),
            stoppedVia: 'left',
          },
        });
      }
      return this.skip(d.businessId, d.id, 'role');
    }

    let fallback: string | null = null;
    if (r.channel === 'whatsapp') {
      if (!job.whatsappAllowed) {
        fallback = 'plan';
      } else if (!this.whatsapp.enabled) {
        fallback = 'disabled';
      } else {
        // The recipient's language when Meta approved that translation,
        // else the English template (i18n PR 5).
        const wa = whatsappMessageFor(job);
        const sent = await this.whatsapp.sendTemplate({
          to: decryptField(r.addressEnc),
          template: WHATSAPP_TEMPLATES.dailySummary.name,
          language:
            (wa.locale ?? 'en') === 'en'
              ? WHATSAPP_TEMPLATES.dailySummary.language
              : wa.locale,
          bodyParams: wa.params,
          buttons: [{ index: 0, subType: 'url', text: wa.dashboardPath }],
        });
        if (sent.ok) {
          await this.prisma.dailySummaryDelivery.updateMany({
            where: { id: d.id, businessId: d.businessId, status: 'queued' },
            data: {
              status: 'sent',
              channel: 'whatsapp',
              providerMessageId: sent.messageId,
              sentAt: new Date(),
              error: null,
            },
          });
          return { status: 'sent', channel: 'whatsapp', fallback: null };
        }
        if (sent.retryable && attempt.made + 1 < attempt.max) {
          throw new RetryableSendError(sent.reason);
        }
        fallback = sent.reason === 'limit_reached' ? 'limit' : sent.reason;
      }
    }
    return this.sendEmail(d.id, r.userId, job, fallback);
  }

  private async sendEmail(
    deliveryId: string,
    userId: string,
    job: DailySummaryJobData,
    fallback: string | null,
  ): Promise<DeliveryOutcome> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user?.email) {
      await this.mark(
        job.businessId,
        deliveryId,
        'failed',
        'email',
        fallback ? `whatsapp:${fallback};no_email` : 'no_email',
      );
      return { status: 'failed', reason: 'no_email' };
    }
    const t = pick(EMAIL_COPY, job.message.locale).summary;
    const note =
      fallback === 'plan'
        ? t.fallbackPlan
        : fallback
          ? t.fallbackFailed
          : undefined;
    try {
      await this.mail.sendDailySummary(
        user.email,
        this.emailFor({ name: job.businessName }, job.message, note),
        deliveryId,
      );
    } catch (err) {
      this.logger.warn(
        `Daily summary email failed for delivery ${deliveryId}: ${err instanceof Error ? err.message.split('\n')[0] : 'unknown'}`,
      );
      await this.mark(
        job.businessId,
        deliveryId,
        'failed',
        'email',
        fallback ? `whatsapp:${fallback};email` : 'email',
      );
      return { status: 'failed', reason: 'email' };
    }
    await this.mark(
      job.businessId,
      deliveryId,
      'sent',
      'email',
      fallback ? `whatsapp:${fallback}` : null,
    );
    return { status: 'sent', channel: 'email', fallback };
  }

  private async mark(
    businessId: string,
    id: string,
    status: 'sent' | 'failed',
    channel: NotificationChannel,
    error: string | null,
  ) {
    await this.prisma.dailySummaryDelivery.updateMany({
      where: { id, businessId, status: 'queued' },
      data: {
        status,
        channel,
        error,
        ...(status === 'sent' && { sentAt: new Date() }),
      },
    });
  }

  private async skip(
    businessId: string,
    id: string,
    reason: DailySummarySkipReason,
  ): Promise<DeliveryOutcome> {
    await this.prisma.dailySummaryDelivery.updateMany({
      where: { id, businessId, status: 'queued' },
      data: { status: 'skipped', error: reason },
    });
    return { status: 'skipped', reason };
  }

  /** The member's role now (uncached; banned or removed = null). */
  private async roleOf(
    businessId: string,
    userId: string,
  ): Promise<string | null> {
    const m = await resolveBusinessMembership(
      this.prisma,
      userId,
      businessId,
    );
    return m?.role ?? null;
  }

  // ── Plan changed: tell WhatsApp recipients once (`summary_paused_v1`) ──

  private async pausedNoticeOnce(b: SummaryBusiness): Promise<void> {
    const ds = (
      b.settings as {
        notifications?: { dailySummary?: { pausedNoticeAt?: unknown } };
      }
    )?.notifications?.dailySummary;
    if (ds?.pausedNoticeAt || !this.whatsapp.enabled) return;
    const recipients = await this.prisma.notificationRecipient.findMany({
      where: { businessId: b.id, channel: 'whatsapp', status: 'active' },
      select: { id: true },
    });
    if (recipients.length === 0) return;
    // Claim under the row lock so two schedulers never both send it.
    const claimed = await this.prisma.$executeRaw`
      UPDATE "restaurants"
      SET "settings" = jsonb_set(
        COALESCE("settings", '{}'::jsonb),
        '{notifications,dailySummary,pausedNoticeAt}',
        to_jsonb(${new Date().toISOString()}::text), true)
      WHERE "id" = ${b.id}
        AND ("settings"->'notifications'->'dailySummary'->>'pausedNoticeAt') IS NULL
        AND ("settings"->'notifications'->'dailySummary') IS NOT NULL`;
    if (claimed !== 1) return;
    for (const r of recipients) {
      await this.queue.add(
        'paused-notice',
        {
          recipientId: r.id,
          ...tenantJobKeys(b.id),
          businessName: b.name,
        } satisfies PausedNoticeJobData,
        {
          jobId: `paused:${r.id}:${formatDateOnlyInTz(new Date(), b.timeZone)}`,
        },
      );
    }
  }

  private async clearPausedNotice(b: SummaryBusiness): Promise<void> {
    const ds = (
      b.settings as {
        notifications?: { dailySummary?: { pausedNoticeAt?: unknown } };
      }
    )?.notifications?.dailySummary;
    if (!ds?.pausedNoticeAt) return;
    await this.prisma.$executeRaw`
      UPDATE "restaurants"
      SET "settings" = "settings" #- '{notifications,dailySummary,pausedNoticeAt}'
      WHERE "id" = ${b.id}`;
  }

  async sendPausedNotice(job: PausedNoticeJobData): Promise<void> {
    const r = await this.prisma.notificationRecipient.findFirst({
      where: {
        id: job.recipientId,
        businessId: job.businessId,
        status: 'active',
        channel: 'whatsapp',
      },
    });
    if (!r) return;
    const sent = await this.whatsapp.sendTemplate({
      to: decryptField(r.addressEnc),
      template: WHATSAPP_TEMPLATES.paused.name,
      language: WHATSAPP_TEMPLATES.paused.language,
      bodyParams: [job.businessName],
    });
    if (!sent.ok && sent.retryable) throw new RetryableSendError(sent.reason);
  }

  /** The paused template as the recipient sees it (docs, preview). */
  static pausedText(businessName: string): string {
    return renderTemplate(SUMMARY_PAUSED_TEMPLATE_BODY, [businessName]);
  }

  // ── "Send me a test" (3 a day) ────────────────────────────────────────

  async sendTest(
    b: SummaryBusiness,
    callerId: string,
    now = new Date(),
  ): Promise<{
    channel: NotificationChannel;
    maskedAddress: string;
    day: string;
    remainingToday: number;
  }> {
    const mine = await this.prisma.notificationRecipient.findMany({
      where: { businessId: b.id, userId: callerId, status: 'active' },
      orderBy: { createdAt: 'asc' },
    });
    const whatsappAllowed = featureGranted(b.tier, 'daily-summary');
    const target =
      mine.find(
        (r) =>
          r.channel === 'whatsapp' && whatsappAllowed && this.whatsapp.enabled,
      ) ??
      mine.find((r) => r.channel === 'email') ??
      mine[0];
    if (!target) {
      throw new ConflictException({
        code: 'DAILY_SUMMARY_NO_RECIPIENT',
        message: 'Add yourself as a recipient and verify your number first.',
      });
    }
    const today = formatDateOnlyInTz(now, b.timeZone);
    const dayStart = wallClockStringToUtc(today, '00:00', b.timeZone);
    const used = await this.prisma.dailySummaryDelivery.count({
      where: {
        businessId: b.id,
        kind: 'test',
        recipient: { userId: callerId },
        createdAt: { gte: dayStart },
      },
    });
    if (used >= DAILY_SUMMARY_LIMITS.testsPerDay) {
      const tomorrow = wallClockStringToUtc(
        shiftDay(today, 1),
        '00:00',
        b.timeZone,
      );
      throw new HttpException(
        {
          code: 'DAILY_SUMMARY_TEST_LIMIT',
          retryAfter: Math.max(
            1,
            Math.ceil((tomorrow.getTime() - now.getTime()) / 1000),
          ),
          message: 'You can send three tests a day. Try again tomorrow.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const day = shiftDay(today, -1);
    // A test always shows the message, even for a day marked closed.
    const message = await this.render(b, day, now, {
      ignoreClosedDay: true,
    });
    const id = randomUUID();
    await this.prisma.dailySummaryDelivery.create({
      data: {
        id,
        businessId: b.id,
        recipientId: target.id,
        businessDay: new Date(`${day}T00:00:00Z`),
        kind: 'test',
        dedupeKey: `test:${target.id}:${id}`,
        channel: target.channel,
      },
    });
    const outcome = await this.deliver({
      deliveryId: id,
      businessId: b.id,
      businessName: b.name,
      whatsappAllowed,
      message,
    });
    if (outcome.status !== 'sent') {
      throw new BadGatewayException({
        code: 'WHATSAPP_SEND_FAILED',
        details: {
          reason:
            outcome.status === 'skipped' ? outcome.reason : outcome.reason,
        },
        message: "The test didn't go out. Check the recipient and try again.",
      });
    }
    const address = decryptField(target.addressEnc);
    const channel = outcome.channel;
    return {
      channel,
      maskedAddress:
        channel === target.channel
          ? maskRecipientAddress(target.channel, address)
          : maskRecipientAddress(
              'email',
              (
                await this.prisma.user.findUnique({
                  where: { id: callerId },
                  select: { email: true },
                })
              )?.email ?? '',
            ),
      day,
      remainingToday: Math.max(0, DAILY_SUMMARY_LIMITS.testsPerDay - used - 1),
    };
  }
}

/** The message WhatsApp sends: the recipient's own when approved, else English. */
export function whatsappMessageFor(
  job: DailySummaryJobData,
): DailySummaryMessage {
  return job.whatsappMessage ?? job.message;
}
