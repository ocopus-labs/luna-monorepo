import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import {
  CAMPAIGN_FOOTER_VERSION,
  type CampaignPauseReason,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { businessMonthRange, resolveEntitlement } from 'src/lib/billing';
import { MailQuotaPausedError, MailService } from 'src/modules/mail';
import {
  decryptField,
  isCiphertextEnvelope,
} from 'src/lib/crypto/field-encryption';
import { startOfDayInTz, addDaysInTz } from 'src/lib/common/utils/date.util';
import {
  frequencyWindowStart,
  isInsideSendWindow,
  isValidReplyTo,
  listUnsubscribeHeaders,
  nextSendWindowStart,
  recipientExclusion,
  renderCampaignEmail,
  sendDayKey,
  signUnsubscribeToken,
} from 'src/lib/customers';
import {
  audienceReasonsSql,
  countsFromReasonRows,
  loadCampaignContext,
  unsubscribeOneClickUrl,
  unsubscribePageUrl,
  type CampaignBusinessContext,
} from './campaign-context';
import { SegmentService } from '../segmentation/segment.service';

export const CAMPAIGN_QUEUE = 'campaign-sends';
export const CAMPAIGN_RUN_JOB = 'run-campaign';

export interface CampaignRunJobData {
  campaignId: string;
  businessId: string;
}

/** Recipients claimed per batch (each is its own short transaction). */
const BATCH = 50;
/** A job that fires a little early still counts as due. */
const DUE_SLACK_MS = 5_000;
/** Pauses that lift on their own; FEATURE_DISABLED needs a person. */
export const AUTO_RESUME_REASONS = [
  'CAMPAIGN_DAILY_CAP_REACHED',
  'CAMPAIGN_OUTSIDE_SEND_WINDOW',
  'MAIL_QUOTA_PAUSED',
  'CAMPAIGN_ALLOWANCE_EXHAUSTED',
] as const;

class DailyCapReached extends Error {}
class AllowanceExhausted extends Error {}

type ClaimOutcome =
  | { kind: 'skipped' }
  | { kind: 'excluded'; reason: string }
  | { kind: 'send'; emailCipher: string; day: string };

export type DispatchOutcome =
  | 'sent'
  | 'failed'
  | 'excluded'
  | 'skipped'
  | 'daily_cap'
  /** Pricing v3 §3.14: the plan's campaign emails this month are used up. */
  | 'allowance'
  | { quotaUntil: Date };

export type RunResult =
  | 'not_due'
  | 'feature_off'
  | 'paused_window'
  | 'paused_daily_cap'
  | 'paused_allowance'
  | 'paused_quota'
  | 'stopped'
  | 'in_progress'
  | 'finished';

/**
 * The campaign worker (BE-CUS-07, -08, -42). Every recipient is claimed with a
 * conditional update before the provider call, so a job that runs twice, two
 * workers, or a crash and retry never email anyone twice; the provider also
 * gets the recipient id as its idempotency key. Consent, the frequency cap and
 * the daily cap are checked per recipient at send time; the business-time
 * window is checked before every recipient. Email is decrypted here only, at
 * the moment of sending, and never logged.
 */
@Injectable()
export class CampaignDispatchService {
  private readonly logger = new Logger(CampaignDispatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly segments: SegmentService,
    @InjectQueue(CAMPAIGN_QUEUE) private readonly queue: Queue,
  ) {}

  /** Enqueue a run at `at` (now when absent). The job id is unique per run time. */
  async enqueueRun(
    campaignId: string,
    businessId: string,
    at?: Date,
    tag = 'run',
  ) {
    const runAt = at ?? new Date();
    const delay = Math.max(0, runAt.getTime() - Date.now());
    await this.queue.add(
      CAMPAIGN_RUN_JOB,
      { campaignId, businessId } satisfies CampaignRunJobData,
      { jobId: `campaign_${campaignId}_${tag}_${runAt.getTime()}`, delay },
    );
  }

  async removeScheduledRun(campaignId: string, at: Date | null) {
    if (!at) return;
    const job = await this.queue.getJob(
      `campaign_${campaignId}_run_${at.getTime()}`,
    );
    if (job) await job.remove().catch(() => undefined);
  }

  /**
   * Build the recipient rows for an audience (unique per campaign × customer ×
   * channel, so a second build adds nobody) and return the breakdown.
   */
  async buildRecipients(
    tx: Prisma.TransactionClient,
    campaign: {
      id: string;
      restaurantId: string;
      segmentId: string | null;
      audience: string;
    },
    ctx: CampaignBusinessContext,
  ) {
    const members = await this.membersSql(campaign, ctx);
    if (!members) {
      return {
        counts: countsFromReasonRows([]),
        segmentName: null as string | null,
      };
    }
    const reasons = audienceReasonsSql(
      ctx.restaurantId,
      members.sql,
      ctx.settings,
      new Date(),
      campaign.id,
    );
    const rows = await tx.$queryRaw<
      Array<{ reason: string | null; n: bigint }>
    >(
      Prisma.sql`SELECT reason, COUNT(*) AS n FROM (${reasons}) x GROUP BY reason`,
    );
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO campaign_recipients
        (id, restaurant_id, campaign_id, customer_id, channel, status, created_at, updated_at)
      SELECT gen_random_uuid()::text, ${ctx.restaurantId}, ${campaign.id}, x.customer_id,
             'email', 'pending', now(), now()
      FROM (${reasons}) x
      WHERE x.reason IS NULL
      ON CONFLICT (campaign_id, customer_id, channel) DO NOTHING`);
    return {
      counts: countsFromReasonRows(rows),
      segmentName: members.segmentName,
    };
  }

  /** The members SQL for a campaign's audience, or null when its segment is gone. */
  async membersSql(
    campaign: {
      restaurantId: string;
      segmentId: string | null;
      audience: string;
    },
    ctx: CampaignBusinessContext,
  ): Promise<{ sql: Prisma.Sql; segmentName: string | null } | null> {
    const active = Prisma.sql`c.status = 'active'`;
    if (campaign.audience === 'segment') {
      if (!campaign.segmentId) return null;
      const seg = await this.prisma.customerSegment.findFirst({
        where: { id: campaign.segmentId, restaurantId: campaign.restaurantId },
        select: { name: true, rules: true },
      });
      if (!seg) return null;
      const { rules, biz } = await this.segments.rulesFor(
        campaign.restaurantId,
        seg.rules,
      );
      return {
        sql: this.segments.membersSql(
          campaign.restaurantId,
          rules,
          biz,
          active,
        ),
        segmentName: seg.name,
      };
    }
    const biz = { timezone: ctx.timezone, loyaltyOn: ctx.loyaltyOn };
    return {
      sql: this.segments.membersSql(campaign.restaurantId, {}, biz, active),
      segmentName: null,
    };
  }

  /** The pause reason is the campaign's status code (`pausedReason`). */
  private async pause(
    campaignId: string,
    restaurantId: string,
    { code: reason }: { code: CampaignPauseReason },
    resumeAt: Date | null,
    from: string[],
  ) {
    const r = await this.prisma.campaign.updateMany({
      where: { id: campaignId, restaurantId, status: { in: from } },
      data: { status: 'paused', pausedReason: reason, resumeAt },
    });
    if (r.count > 0 && resumeAt)
      await this.enqueueRun(campaignId, restaurantId, resumeAt, 'resume');
    this.logger.log(
      `Campaign ${campaignId} paused: ${reason}${resumeAt ? ` until ${resumeAt.toISOString()}` : ''}`,
    );
  }

  /** One run of a campaign: transition if due, then send what is pending. */
  async run(campaignId: string, businessId: string): Promise<RunResult> {
    const ctx = await loadCampaignContext(this.prisma, businessId);
    let campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, restaurantId: businessId },
    });
    if (!ctx || !campaign) return 'stopped';
    const now = new Date();

    if (!ctx.campaignsOn) {
      if (
        ['scheduled', 'sending', 'paused'].includes(campaign.status) &&
        campaign.pausedReason !== 'FEATURE_DISABLED'
      ) {
        await this.pause(
          campaign.id,
          businessId,
          { code: 'FEATURE_DISABLED' },
          null,
          ['scheduled', 'sending', 'paused'],
        );
      }
      return 'feature_off';
    }

    // Due transitions. Each is a compare-and-set: of two jobs firing together,
    // one moves the row; the other sees `sending` and only helps send.
    if (campaign.status === 'scheduled') {
      if (
        !campaign.scheduledAt ||
        campaign.scheduledAt.getTime() > now.getTime() + DUE_SLACK_MS
      )
        return 'not_due';
      const moved = await this.prisma.$transaction(async (tx) => {
        const r = await tx.campaign.updateMany({
          where: {
            id: campaign!.id,
            restaurantId: businessId,
            status: 'scheduled',
          },
          data: {
            status: 'sending',
            sendStartedAt: now,
            footerVersion: CAMPAIGN_FOOTER_VERSION,
          },
        });
        if (r.count === 0) return false;
        const built = await this.buildRecipients(tx, campaign!, ctx);
        await tx.campaign.updateMany({
          where: { id: campaign!.id, restaurantId: businessId },
          data: {
            audienceSnapshot: snapshot(
              built.counts,
              built.segmentName,
            ) as object,
          },
        });
        return true;
      });
      if (moved)
        this.logger.log(`Campaign ${campaign.id} scheduled send started`);
    } else if (campaign.status === 'paused') {
      const auto = (AUTO_RESUME_REASONS as readonly string[]).includes(
        campaign.pausedReason ?? '',
      );
      if (
        !auto ||
        !campaign.resumeAt ||
        campaign.resumeAt.getTime() > now.getTime() + DUE_SLACK_MS
      )
        return 'not_due';
      await this.prisma.campaign.updateMany({
        where: {
          id: campaign.id,
          restaurantId: businessId,
          status: 'paused',
          pausedReason: campaign.pausedReason,
        },
        data: { status: 'sending', pausedReason: null, resumeAt: null },
      });
    }
    campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, restaurantId: businessId },
    });
    if (!campaign || campaign.status !== 'sending') return 'stopped';

    if (
      !isInsideSendWindow(new Date(), ctx.timezone, ctx.settings.sendWindow)
    ) {
      await this.pause(
        campaign.id,
        businessId,
        { code: 'CAMPAIGN_OUTSIDE_SEND_WINDOW' },
        nextSendWindowStart(new Date(), ctx.timezone, ctx.settings.sendWindow),
        ['sending'],
      );
      return 'paused_window';
    }

    // Pricing v3 §3.14: the plan's campaign emails per business-local month
    // (-1 unlimited, 0 none; Pro 2,000), read once per run and checked per
    // send against the month's counters. Credits (later) will top it up.
    const allowance = (await resolveEntitlement(this.prisma, businessId)).limits
      .campaignEmails;

    for (;;) {
      const live = await this.prisma.campaign.findFirst({
        where: { id: campaign.id, restaurantId: businessId },
        select: { status: true },
      });
      if (live?.status !== 'sending') return 'stopped';
      const batch = await this.prisma.campaignRecipient.findMany({
        where: {
          campaignId: campaign.id,
          restaurantId: businessId,
          status: { in: ['pending', 'deferred'] },
        },
        select: { id: true, customerId: true },
        orderBy: { id: 'asc' },
        take: BATCH,
      });
      if (batch.length === 0) break;
      for (const r of batch) {
        const at = new Date();
        if (!isInsideSendWindow(at, ctx.timezone, ctx.settings.sendWindow)) {
          await this.pause(
            campaign.id,
            businessId,
            { code: 'CAMPAIGN_OUTSIDE_SEND_WINDOW' },
            nextSendWindowStart(at, ctx.timezone, ctx.settings.sendWindow),
            ['sending'],
          );
          return 'paused_window';
        }
        const outcome = await this.dispatchOne(campaign, r, ctx, allowance);
        if (outcome === 'allowance') {
          // Resumes by itself when the next business-local month starts
          // (the allowance renews), inside the send window.
          await this.pause(
            campaign.id,
            businessId,
            { code: 'CAMPAIGN_ALLOWANCE_EXHAUSTED' },
            nextSendWindowStart(
              businessMonthRange(at, ctx.timezone).end,
              ctx.timezone,
              ctx.settings.sendWindow,
            ),
            ['sending'],
          );
          return 'paused_allowance';
        }
        if (outcome === 'daily_cap') {
          const tomorrow = startOfDayInTz(
            addDaysInTz(at, 1, ctx.timezone),
            ctx.timezone,
          );
          await this.pause(
            campaign.id,
            businessId,
            { code: 'CAMPAIGN_DAILY_CAP_REACHED' },
            nextSendWindowStart(
              tomorrow,
              ctx.timezone,
              ctx.settings.sendWindow,
            ),
            ['sending'],
          );
          return 'paused_daily_cap';
        }
        if (typeof outcome === 'object') {
          const resume = nextSendWindowStart(
            outcome.quotaUntil,
            ctx.timezone,
            ctx.settings.sendWindow,
          );
          await this.pause(
            campaign.id,
            businessId,
            { code: 'MAIL_QUOTA_PAUSED' },
            resume,
            ['sending'],
          );
          return 'paused_quota';
        }
      }
    }
    return (await this.finalize(campaign.id, businessId))
      ? 'finished'
      : 'in_progress';
  }

  /**
   * Claim → check → count → send, for one recipient. The claim, the
   * eligibility re-check and the daily-cap increment share one transaction
   * under a per-customer advisory lock, so two campaigns can't both pass the
   * frequency cap for the same person, and a cap refusal rolls the claim back.
   */
  async dispatchOne(
    campaign: {
      id: string;
      restaurantId: string;
      subject: string | null;
      body: string;
      replyTo: string | null;
      fromName: string | null;
    },
    recipient: { id: string; customerId: string },
    ctx: CampaignBusinessContext,
    /**
     * Pricing v3 §3.14: campaign emails the plan allows this business-local
     * month (`limits.campaignEmails`: -1 unlimited, 0 none).
     */
    monthlyAllowance: number,
  ): Promise<DispatchOutcome> {
    const now = new Date();
    const day = sendDayKey(now, ctx.timezone);
    let claim: ClaimOutcome;
    try {
      claim = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`campaign-recipient:${ctx.restaurantId}:${recipient.customerId}`}, 0))`,
        );
        const claimed = await tx.campaignRecipient.updateMany({
          where: {
            id: recipient.id,
            restaurantId: ctx.restaurantId,
            status: { in: ['pending', 'deferred'] },
          },
          data: {
            status: 'sending',
            claimedAt: now,
            attempts: { increment: 1 },
          },
        });
        if (claimed.count === 0) return { kind: 'skipped' } as const;

        const [customer, consent, recent] = await Promise.all([
          tx.customer.findFirst({
            where: { id: recipient.customerId, restaurantId: ctx.restaurantId },
            select: {
              status: true,
              erasedAt: true,
              mergedIntoId: true,
              email: true,
            },
          }),
          tx.customerConsent.findFirst({
            where: {
              restaurantId: ctx.restaurantId,
              customerId: recipient.customerId,
              channel: 'email',
              purpose: 'marketing',
            },
            select: { state: true },
          }),
          tx.campaignRecipient.count({
            where: {
              restaurantId: ctx.restaurantId,
              customerId: recipient.customerId,
              channel: 'email',
              id: { not: recipient.id },
              OR: [
                {
                  status: 'sent',
                  sentAt: {
                    gte: frequencyWindowStart(
                      now,
                      ctx.settings.frequencyCap.days,
                    ),
                  },
                },
                { status: 'sending' },
              ],
            },
          }),
        ]);
        const reason = recipientExclusion({
          customer: customer
            ? {
                status: customer.status,
                erasedAt: customer.erasedAt,
                mergedIntoId: customer.mergedIntoId,
                hasEmail: !!customer.email,
              }
            : null,
          consentState: consent?.state ?? null,
          recentSends: recent,
          frequencyCap: ctx.settings.frequencyCap.count,
        });
        if (reason) {
          await tx.campaignRecipient.updateMany({
            where: { id: recipient.id, restaurantId: ctx.restaurantId },
            data: { status: 'excluded', excludedReason: reason },
          });
          return { kind: 'excluded', reason } as const;
        }
        if (monthlyAllowance !== -1) {
          // One business's sends queue here so the month's sum and this
          // send's count agree (two campaigns can't both take the last one).
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`campaign-allowance:${ctx.restaurantId}`}, 0))`,
          );
          const month = `${day.slice(0, 7)}-01`;
          const [row] = await tx.$queryRaw<Array<{ sent: number | null }>>(
            Prisma.sql`SELECT COALESCE(SUM(sent), 0)::int AS sent FROM marketing_send_counters
              WHERE restaurant_id = ${ctx.restaurantId} AND channel = 'email'
                AND day >= ${month}::date AND day < (${month}::date + interval '1 month')`,
          );
          if (Number(row?.sent ?? 0) >= monthlyAllowance) {
            throw new AllowanceExhausted();
          }
        }
        const counted = await tx.$queryRaw<Array<{ sent: number }>>(Prisma.sql`
          INSERT INTO marketing_send_counters (restaurant_id, day, channel, sent, updated_at)
          VALUES (${ctx.restaurantId}, ${day}::date, 'email', 1, now())
          ON CONFLICT (restaurant_id, day, channel) DO UPDATE
            SET sent = marketing_send_counters.sent + 1, updated_at = now()
            WHERE marketing_send_counters.sent < ${ctx.settings.dailyCap}
          RETURNING sent`);
        if (counted.length === 0) throw new DailyCapReached();
        return { kind: 'send', emailCipher: customer!.email!, day } as const;
      });
    } catch (e) {
      if (e instanceof DailyCapReached) return 'daily_cap';
      // The claim rolled back: the recipient stays pending for next month.
      if (e instanceof AllowanceExhausted) return 'allowance';
      throw e;
    }
    if (claim.kind === 'skipped') return 'skipped';
    if (claim.kind === 'excluded') return 'excluded';

    const email = decryptField(claim.emailCipher);
    if (!email || isCiphertextEnvelope(email) || !email.includes('@')) {
      await this.finishRecipient(recipient.id, ctx.restaurantId, {
        status: 'failed',
        errorCode: 'PII_UNAVAILABLE',
      });
      await this.uncount(ctx.restaurantId, claim.day);
      return 'failed';
    }
    const token = signUnsubscribeToken({
      restaurantId: ctx.restaurantId,
      customerId: recipient.customerId,
      channel: 'email',
      campaignId: campaign.id,
    });
    const rendered = renderCampaignEmail({
      subject: campaign.subject ?? '',
      body: campaign.body,
      businessName: ctx.businessName,
      postalAddress: ctx.postalAddress ?? '',
      accent: ctx.accent,
      unsubscribeUrl: unsubscribePageUrl(token),
    });
    const replyTo =
      campaign.replyTo && isValidReplyTo(campaign.replyTo)
        ? campaign.replyTo
        : undefined;
    try {
      const res = await this.mail.send({
        to: email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: listUnsubscribeHeaders(unsubscribeOneClickUrl(token)),
        replyTo,
        fromName: campaign.fromName ?? ctx.fromName,
        idempotencyKey: `campaign-recipient-${recipient.id}`,
      });
      await this.finishRecipient(recipient.id, ctx.restaurantId, {
        status: 'sent',
        sentAt: new Date(),
        providerMessageId: res.id ?? null,
        errorCode: null,
      });
      return 'sent';
    } catch (e) {
      if (e instanceof MailQuotaPausedError) {
        // Nothing left the building: deferred (retryable), and not counted.
        const deferred = { code: 'MAIL_QUOTA_PAUSED' } as const;
        await this.finishRecipient(recipient.id, ctx.restaurantId, {
          status: 'deferred',
          errorCode: deferred.code,
        });
        await this.uncount(ctx.restaurantId, claim.day);
        return { quotaUntil: e.until };
      }
      this.logger.warn(
        `Campaign ${campaign.id} recipient ${recipient.id} failed at the provider`,
      );
      await this.finishRecipient(recipient.id, ctx.restaurantId, {
        status: 'failed',
        errorCode: 'PROVIDER_ERROR',
      });
      return 'failed';
    }
  }

  private finishRecipient(
    id: string,
    restaurantId: string,
    data: Prisma.CampaignRecipientUpdateManyMutationInput,
  ) {
    return this.prisma.campaignRecipient.updateMany({
      where: { id, restaurantId, status: 'sending' },
      data,
    });
  }

  private uncount(restaurantId: string, day: string) {
    return this.prisma.$executeRaw(Prisma.sql`
      UPDATE marketing_send_counters SET sent = GREATEST(0, sent - 1), updated_at = now()
      WHERE restaurant_id = ${restaurantId} AND day = ${day}::date AND channel = 'email'`);
  }

  /**
   * Close a campaign when nothing is pending, deferred or in flight: sent,
   * partially_failed (some failed) or failed (none sent, some failed).
   * Returns whether it closed.
   */
  async finalize(campaignId: string, restaurantId: string): Promise<boolean> {
    const rows = await this.prisma.campaignRecipient.groupBy({
      by: ['status'],
      where: { campaignId, restaurantId },
      _count: { _all: true },
    });
    const n = (s: string) => rows.find((r) => r.status === s)?._count._all ?? 0;
    if (n('pending') + n('deferred') + n('sending') > 0) return false;
    const sent = n('sent');
    const failed = n('failed');
    const status =
      failed === 0 ? 'sent' : sent === 0 ? 'failed' : 'partially_failed';
    const now = new Date();
    const r = await this.prisma.campaign.updateMany({
      where: { id: campaignId, restaurantId, status: 'sending' },
      data: {
        status,
        sendFinishedAt: now,
        sentAt: now,
        stats: { sent, failed, delivered: sent, opened: 0 },
      },
    });
    if (r.count > 0)
      this.logger.log(
        `Campaign ${campaignId} ${status}: ${sent} sent, ${failed} failed`,
      );
    return true;
  }
}

export function snapshot(
  counts: {
    total: number;
    willReceive: number;
    excluded: Record<string, number>;
  },
  segmentName: string | null,
) {
  return {
    total: counts.total,
    willReceive: counts.willReceive,
    excluded: counts.excluded,
    segmentName,
    takenAt: new Date().toISOString(),
  };
}
