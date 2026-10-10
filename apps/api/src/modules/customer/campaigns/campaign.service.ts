import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import {
  CAMPAIGN_CHANNELS_ACCEPTED,
  CAMPAIGN_FOOTER_VERSION,
  maskEmailAddress,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MailService } from 'src/modules/mail';
import {
  campaignSettingsError,
  isInsideSendWindow,
  nextSendWindowStart,
  parseBusinessWallClock,
  renderCampaignEmail,
  scheduleRefusal,
  sendDayKey,
  signUnsubscribeToken,
  type CampaignSendSettings,
} from 'src/lib/customers';
import {
  formatTimeInTz,
  formatDateOnlyInTz,
} from 'src/lib/common/utils/date.util';
import {
  CreateCampaignDto,
  SendCampaignDto,
  UpdateCampaignSettingsDto,
} from './dto';
import {
  audienceReasonsSql,
  countsFromReasonRows,
  loadCampaignContext,
  unsubscribePageUrl,
  type CampaignBusinessContext,
} from './campaign-context';
import {
  AUTO_RESUME_REASONS,
  CampaignDispatchService,
  snapshot,
} from './campaign-dispatch.service';
import type { CustomerViewer } from '../customer-view';

type CampaignRow = Prisma.CampaignGetPayload<{
  include: { segment: { select: { id: true; name: true } } };
}>;

const SENDABLE = ['draft', 'scheduled'];

function requestHash(dto: SendCampaignDto): string {
  return createHash('sha256')
    .update(JSON.stringify({ sendAt: dto.sendAt ?? null }))
    .digest('hex');
}

/**
 * Campaigns (customers-brief §5.7, §6.7; BE-CUS-06 at send, -07, -08, -26,
 * -42). Drafts are created, then sent or scheduled once through a locked
 * state transition keyed by the attempt key. Figures come from recipient rows.
 */
@Injectable()
export class CampaignService {
  private readonly logger = new Logger(CampaignService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatch: CampaignDispatchService,
    private readonly mail: MailService,
  ) {}

  private async context(businessId: string): Promise<CampaignBusinessContext> {
    const ctx = await loadCampaignContext(this.prisma, businessId);
    if (!ctx)
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found',
      });
    return ctx;
  }

  private notFound(): never {
    throw new NotFoundException({
      code: 'CAMPAIGN_NOT_FOUND',
      message: 'Campaign not found',
    });
  }

  private async load(businessId: string, id: string): Promise<CampaignRow> {
    const c = await this.prisma.campaign.findFirst({
      where: { id, restaurantId: businessId },
      include: { segment: { select: { id: true, name: true } } },
    });
    if (!c) this.notFound();
    return c;
  }

  // ── Reads ──────────────────────────────────────────────────────────────

  private async figures(businessId: string, campaignIds: string[]) {
    const out = new Map<string, ReturnType<typeof emptyFigures>>();
    if (!campaignIds.length) return out;
    const rows = await this.prisma.campaignRecipient.groupBy({
      by: ['campaignId', 'status', 'errorCode', 'excludedReason'],
      where: { restaurantId: businessId, campaignId: { in: campaignIds } },
      _count: { _all: true },
    });
    for (const id of campaignIds) out.set(id, emptyFigures());
    for (const r of rows) {
      const f = out.get(r.campaignId);
      const n = r._count._all;
      f.recipients += n;
      switch (r.status) {
        case 'pending':
          f.pending += n;
          break;
        case 'sending':
          f.sending += n;
          break;
        case 'sent':
          f.sent += n;
          break;
        case 'deferred':
          f.deferred += n;
          break;
        case 'cancelled':
          f.cancelled += n;
          break;
        case 'failed':
          f.failed += n;
          if (r.errorCode === 'PROVIDER_ERROR') f.failedProvider += n;
          else if (r.errorCode === 'PII_UNAVAILABLE') f.failedUnavailable += n;
          else f.failedUnknown += n;
          break;
        case 'excluded':
          f.excludedAtSend += n;
          if (r.excludedReason === 'no_consent') f.excludedNoConsent += n;
          else if (r.excludedReason === 'unsubscribed')
            f.excludedUnsubscribed += n;
          else if (r.excludedReason === 'no_email') f.excludedNoEmail += n;
          else if (r.excludedReason === 'frequency_cap')
            f.excludedFrequencyCap += n;
          else f.excludedInactive += n;
          break;
      }
    }
    return out;
  }

  private async view(businessId: string, rows: CampaignRow[]) {
    const figures = await this.figures(
      businessId,
      rows.map((r) => r.id),
    );
    const creators = [...new Set(rows.map((r) => r.createdBy))];
    const users = creators.length
      ? await this.prisma.user.findMany({
          where: { id: { in: creators } },
          select: { id: true, name: true },
        })
      : [];
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      channel: c.channel,
      status: c.status,
      audience: c.audience,
      segment: c.segment ? { id: c.segment.id, name: c.segment.name } : null,
      segmentDeleted: c.audience === 'segment' && !c.segmentId,
      subject: c.subject,
      body: c.body,
      fromName: c.fromName,
      scheduledAt: c.scheduledAt,
      sentAt: c.sentAt,
      sendStartedAt: c.sendStartedAt,
      sendFinishedAt: c.sendFinishedAt,
      pausedReason: c.pausedReason,
      resumeAt: c.resumeAt,
      audienceSnapshot: (c.audienceSnapshot ?? null) as never,
      figures: figures.get(c.id) ?? emptyFigures(),
      createdByName: nameOf.get(c.createdBy) ?? null,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }));
  }

  async getCampaigns(businessId: string) {
    const rows = await this.prisma.campaign.findMany({
      where: { restaurantId: businessId },
      orderBy: { createdAt: 'desc' },
      include: { segment: { select: { id: true, name: true } } },
      take: 200,
    });
    return { campaigns: await this.view(businessId, rows) };
  }

  async getCampaign(businessId: string, id: string) {
    const [c, ctx] = await Promise.all([
      this.load(businessId, id),
      this.context(businessId),
    ]);
    const [campaign] = await this.view(businessId, [c]);
    return { campaign, timezone: ctx.timezone };
  }

  /** Legacy stats route: the same figures as the detail. */
  async getCampaignStats(businessId: string, id: string) {
    return this.getCampaign(businessId, id);
  }

  // ── Create / delete ────────────────────────────────────────────────────

  async createCampaign(
    businessId: string,
    dto: CreateCampaignDto,
    userId: string,
  ) {
    const channel = dto.channel ?? 'email';
    if (!(CAMPAIGN_CHANNELS_ACCEPTED as readonly string[]).includes(channel)) {
      throw new UnprocessableEntityException({
        code: 'CAMPAIGN_CHANNEL_UNAVAILABLE',
        message: 'Only email campaigns are available for now.',
      });
    }
    if (dto.segmentId) {
      const seg = await this.prisma.customerSegment.findFirst({
        where: { id: dto.segmentId, restaurantId: businessId },
        select: { id: true },
      });
      if (!seg)
        throw new NotFoundException({
          code: 'SEGMENT_NOT_FOUND',
          message: 'Segment not found',
        });
    }
    const row = await this.prisma.campaign.create({
      data: {
        restaurantId: businessId,
        segmentId: dto.segmentId ?? null,
        audience: dto.segmentId ? 'segment' : 'all',
        name: dto.name.trim(),
        channel,
        subject: dto.subject.trim(),
        body: dto.body,
        status: 'draft',
        createdBy: userId,
      },
      include: { segment: { select: { id: true, name: true } } },
    });
    await this.audit(businessId, userId, 'campaign.create', row.id, {
      audience: row.audience,
    });
    const [campaign] = await this.view(businessId, [row]);
    return { message: 'Campaign created', campaign };
  }

  async deleteCampaign(businessId: string, id: string, userId?: string) {
    const c = await this.load(businessId, id);
    if (
      !['draft', 'cancelled', 'sent', 'partially_failed', 'failed'].includes(
        c.status,
      )
    ) {
      throw new ConflictException({
        code: 'CAMPAIGN_NOT_EDITABLE',
        message: 'Unschedule or cancel this campaign before deleting it.',
        details: { status: c.status },
      });
    }
    await this.prisma.campaign.deleteMany({
      where: { id, restaurantId: businessId, status: c.status },
    });
    if (userId)
      await this.audit(businessId, userId, 'campaign.delete', id, {
        status: c.status,
      });
    return { message: 'Campaign deleted' };
  }

  // ── Audience ───────────────────────────────────────────────────────────

  private async sentToday(ctx: CampaignBusinessContext): Promise<number> {
    const day = sendDayKey(new Date(), ctx.timezone);
    const rows = await this.prisma.$queryRaw<
      Array<{ sent: number }>
    >(Prisma.sql`
      SELECT sent FROM marketing_send_counters
      WHERE restaurant_id = ${ctx.restaurantId} AND day = ${day}::date AND channel = 'email'`);
    return Number(rows[0]?.sent ?? 0);
  }

  /** The breakdown the composer shows before Send (§5.7 step 1). */
  async audience(
    businessId: string,
    segmentId: string | null,
    campaignId: string | null = null,
  ) {
    const ctx = await this.context(businessId);
    let segmentDeleted = false;
    let segment = segmentId;
    if (campaignId) {
      const c = await this.load(businessId, campaignId);
      segment = c.segmentId;
      segmentDeleted = c.audience === 'segment' && !c.segmentId;
    }
    if (segment) {
      const s = await this.prisma.customerSegment.findFirst({
        where: { id: segment, restaurantId: businessId },
        select: { id: true },
      });
      if (!s)
        throw new NotFoundException({
          code: 'SEGMENT_NOT_FOUND',
          message: 'Segment not found',
        });
    }
    const members = segmentDeleted
      ? null
      : await this.dispatch.membersSql(
          {
            restaurantId: businessId,
            segmentId: segment,
            audience: segment ? 'segment' : 'all',
          },
          ctx,
        );
    const counts = members
      ? countsFromReasonRows(
          await this.prisma.$queryRaw<
            Array<{ reason: string | null; n: bigint }>
          >(Prisma.sql`
            SELECT reason, COUNT(*) AS n
            FROM (${audienceReasonsSql(businessId, members.sql, ctx.settings, new Date(), campaignId)}) x
            GROUP BY reason`),
        )
      : countsFromReasonRows([]);
    const sentToday = await this.sentToday(ctx);
    return {
      ...counts,
      dailyCap: ctx.settings.dailyCap,
      sentToday,
      leftToday: Math.max(0, ctx.settings.dailyCap - sentToday),
      segmentDeleted,
    };
  }

  // ── Send / schedule ────────────────────────────────────────────────────

  private windowDetails(ctx: CampaignBusinessContext, now: Date) {
    const next = nextSendWindowStart(
      now,
      ctx.timezone,
      ctx.settings.sendWindow,
    );
    return {
      window: ctx.settings.sendWindow,
      timezone: ctx.timezone,
      nextWindowStart: next.toISOString(),
      nextWindowStartLocal: `${formatDateOnlyInTz(next, ctx.timezone)}T${formatTimeInTz(next, ctx.timezone)}`,
    };
  }

  private assertSender(ctx: CampaignBusinessContext) {
    if (!ctx.postalAddress || !ctx.postalAddress.trim()) {
      throw new UnprocessableEntityException({
        code: 'CAMPAIGN_SENDER_INCOMPLETE',
        message:
          'Add the business postal address in campaign settings before sending.',
        details: { missing: 'postalAddress' },
      });
    }
  }

  /**
   * `POST …/campaigns/:id/send` (BE-CUS-07). One conditional update moves the
   * row out of draft/scheduled; the loser of a race gets 409
   * CAMPAIGN_ALREADY_SENDING. A replay with the same attempt key returns the
   * first result; the key with a different body is IDEMPOTENCY_KEY_REUSED.
   */
  async sendCampaign(
    businessId: string,
    id: string,
    dto: SendCampaignDto,
    viewer: CustomerViewer,
  ) {
    const hash = requestHash(dto);
    const c = await this.load(businessId, id);
    if (c.idempotencyKey && c.idempotencyKey === dto.idempotencyKey) {
      if (c.sendRequestHash !== hash) this.keyReused();
      const [campaign] = await this.view(businessId, [c]);
      return { campaign, replayed: true };
    }
    if (!SENDABLE.includes(c.status)) {
      throw new ConflictException({
        code: 'CAMPAIGN_ALREADY_SENDING',
        message: 'This campaign is already on its way.',
        details: { status: c.status },
      });
    }
    if (
      !(CAMPAIGN_CHANNELS_ACCEPTED as readonly string[]).includes(c.channel)
    ) {
      throw new UnprocessableEntityException({
        code: 'CAMPAIGN_CHANNEL_UNAVAILABLE',
        message: 'Only email campaigns are available for now.',
      });
    }
    const ctx = await this.context(businessId);
    this.assertSender(ctx);
    const now = new Date();

    let at: Date | null = null;
    if (dto.sendAt) {
      at = parseBusinessWallClock(dto.sendAt, ctx.timezone);
      const refusal = scheduleRefusal(
        at,
        now,
        ctx.timezone,
        ctx.settings.sendWindow,
      );
      if (refusal) this.refuseSchedule(refusal, ctx, at ?? now);
    } else if (
      !isInsideSendWindow(now, ctx.timezone, ctx.settings.sendWindow)
    ) {
      this.refuseSchedule('CAMPAIGN_OUTSIDE_SEND_WINDOW', ctx, now);
    }

    const audience = await this.audience(businessId, null, id);
    if (audience.segmentDeleted || audience.willReceive === 0) {
      throw new UnprocessableEntityException({
        code: 'CAMPAIGN_NO_RECIPIENTS',
        message: audience.segmentDeleted
          ? 'Its segment was deleted. Create the campaign again with a new audience.'
          : 'Nobody in this audience can receive it.',
        details: {
          excluded: audience.excluded,
          segmentDeleted: audience.segmentDeleted,
        },
      });
    }

    const previousRunAt = c.status === 'scheduled' ? c.scheduledAt : null;
    let moved: CampaignRow;
    try {
      moved = await this.prisma.$transaction(async (tx) => {
        const r = await tx.campaign.updateMany({
          where: { id, restaurantId: businessId, status: { in: SENDABLE } },
          data: {
            status: at ? 'scheduled' : 'sending',
            idempotencyKey: dto.idempotencyKey,
            sendRequestHash: hash,
            scheduledAt: at,
            sendStartedAt: at ? null : now,
            pausedReason: null,
            resumeAt: null,
            fromName: ctx.fromName,
            replyTo: ctx.settings.replyTo,
            footerVersion: CAMPAIGN_FOOTER_VERSION,
          },
        });
        if (r.count === 0) {
          throw new ConflictException({
            code: 'CAMPAIGN_ALREADY_SENDING',
            message: 'This campaign is already on its way.',
          });
        }
        if (!at) {
          const built = await this.dispatch.buildRecipients(tx, c, ctx);
          await tx.campaign.updateMany({
            where: { id, restaurantId: businessId },
            data: {
              audienceSnapshot: snapshot(
                built.counts,
                built.segmentName,
              ) as object,
            },
          });
        }
        return tx.campaign.findFirstOrThrow({
          where: { id, restaurantId: businessId },
          include: { segment: { select: { id: true, name: true } } },
        });
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      )
        this.keyReused();
      throw e;
    }

    if (previousRunAt)
      await this.dispatch.removeScheduledRun(id, previousRunAt);
    try {
      await this.dispatch.enqueueRun(id, businessId, at ?? undefined);
    } catch (e) {
      // Redis down: the sweeper picks up due scheduled and stalled sending
      // campaigns, so the send is not lost.
      this.logger.warn(
        `Campaign ${id}: enqueue failed (${e instanceof Error ? e.message : 'unknown'}); the sweeper will pick it up`,
      );
    }
    await this.audit(
      businessId,
      viewer.userId,
      at ? 'campaign.schedule' : 'campaign.send',
      id,
      {
        willReceive: audience.willReceive,
        scheduledAt: at?.toISOString() ?? null,
      },
    );
    const [campaign] = await this.view(businessId, [moved]);
    return { campaign, replayed: false };
  }

  private keyReused(): never {
    throw new ConflictException({
      code: 'IDEMPOTENCY_KEY_REUSED',
      message:
        'This attempt key was used for a different send. Start a new send.',
    });
  }

  private refuseSchedule(
    reason: 'CAMPAIGN_OUTSIDE_SEND_WINDOW' | 'CAMPAIGN_SCHEDULE_INVALID',
    ctx: CampaignBusinessContext,
    at: Date,
  ): never {
    const details = this.windowDetails(ctx, at);
    if (reason === 'CAMPAIGN_OUTSIDE_SEND_WINDOW') {
      const { start, end } = ctx.settings.sendWindow;
      throw new UnprocessableEntityException({
        code: 'CAMPAIGN_OUTSIDE_SEND_WINDOW',
        message: `Emails go out between ${start} and ${end}.`,
        details,
      });
    }
    throw new UnprocessableEntityException({
      code: 'CAMPAIGN_SCHEDULE_INVALID',
      message: 'Pick a time in the next 90 days.',
      details,
    });
  }

  /** Scheduled → draft; the delayed job is removed (and would no-op anyway). */
  async unschedule(businessId: string, id: string, viewer: CustomerViewer) {
    const c = await this.load(businessId, id);
    const r = await this.prisma.campaign.updateMany({
      where: { id, restaurantId: businessId, status: 'scheduled' },
      data: {
        status: 'draft',
        scheduledAt: null,
        idempotencyKey: null,
        sendRequestHash: null,
      },
    });
    if (r.count === 0) this.notEditable(c.status);
    await this.dispatch.removeScheduledRun(id, c.scheduledAt);
    await this.audit(businessId, viewer.userId, 'campaign.unschedule', id, {});
    return this.getCampaign(businessId, id);
  }

  /**
   * Paused → sending (or back to scheduled when its time is still ahead).
   * Needed after the feature was turned off and on again (D17); automatic
   * pauses resume on their own but can be resumed early inside the window.
   */
  async resume(businessId: string, id: string, viewer: CustomerViewer) {
    const c = await this.load(businessId, id);
    if (c.status !== 'paused') this.notEditable(c.status);
    const ctx = await this.context(businessId);
    const now = new Date();
    if (
      c.pausedReason === 'CAMPAIGN_DAILY_CAP_REACHED' &&
      (await this.sentToday(ctx)) >= ctx.settings.dailyCap
    ) {
      throw new ConflictException({
        code: 'CAMPAIGN_NOT_EDITABLE',
        message:
          "Today's email limit is used up. It resumes on its own tomorrow.",
        details: { status: c.status, pausedReason: c.pausedReason },
      });
    }
    // A campaign paused before its scheduled time ever fired has no
    // recipients yet: it goes back to scheduled (its own time, or now).
    const built = await this.prisma.campaignRecipient.count({
      where: { campaignId: id, restaurantId: businessId },
    });
    const future = !!c.scheduledAt && c.scheduledAt.getTime() > now.getTime();
    if (
      !(built === 0 && future) &&
      !isInsideSendWindow(now, ctx.timezone, ctx.settings.sendWindow)
    ) {
      this.refuseSchedule('CAMPAIGN_OUTSIDE_SEND_WINDOW', ctx, now);
    }
    const runAt = built === 0 && future ? c.scheduledAt : now;
    const r = await this.prisma.campaign.updateMany({
      where: { id, restaurantId: businessId, status: 'paused' },
      data:
        built === 0
          ? {
              status: 'scheduled',
              scheduledAt: runAt,
              pausedReason: null,
              resumeAt: null,
            }
          : { status: 'sending', pausedReason: null, resumeAt: null },
    });
    if (r.count === 0) this.notEditable('paused');
    await this.dispatch.enqueueRun(
      id,
      businessId,
      runAt,
      built === 0 ? 'run' : 'resume',
    );
    await this.audit(businessId, viewer.userId, 'campaign.resume', id, {
      pausedReason: c.pausedReason,
    });
    return this.getCampaign(businessId, id);
  }

  /** Stop a sending or paused campaign; recipients not yet emailed are cancelled. */
  async cancel(businessId: string, id: string, viewer: CustomerViewer) {
    const c = await this.load(businessId, id);
    const r = await this.prisma.$transaction(async (tx) => {
      const moved = await tx.campaign.updateMany({
        where: {
          id,
          restaurantId: businessId,
          status: { in: ['sending', 'paused', 'scheduled'] },
        },
        data: {
          status: 'cancelled',
          pausedReason: null,
          resumeAt: null,
          sendFinishedAt: new Date(),
        },
      });
      if (moved.count === 0) return 0;
      await tx.campaignRecipient.updateMany({
        where: {
          campaignId: id,
          restaurantId: businessId,
          status: { in: ['pending', 'deferred'] },
        },
        data: { status: 'cancelled' },
      });
      return moved.count;
    });
    if (r === 0) this.notEditable(c.status);
    if (c.status === 'scheduled')
      await this.dispatch.removeScheduledRun(id, c.scheduledAt);
    await this.audit(businessId, viewer.userId, 'campaign.cancel', id, {
      from: c.status,
    });
    return this.getCampaign(businessId, id);
  }

  private notEditable(status: string): never {
    throw new ConflictException({
      code: 'CAMPAIGN_NOT_EDITABLE',
      message: 'That does not apply to this campaign now.',
      details: { status },
    });
  }

  // ── Message preview and test ───────────────────────────────────────────

  async render(businessId: string, subject: string, body: string) {
    const ctx = await this.context(businessId);
    return renderCampaignEmail({
      subject,
      body,
      businessName: ctx.businessName,
      postalAddress: ctx.postalAddress ?? 'Postal address not set',
      accent: ctx.accent,
      unsubscribeUrl: unsubscribePageUrl('preview'),
    });
  }

  /**
   * "Send a test to me" (M+): only to the signed-in user's own address, with
   * a [Test] subject. Not counted against caps, no recipient row.
   */
  async sendTest(
    businessId: string,
    id: string,
    viewer: CustomerViewer & { email: string },
  ) {
    const c = await this.load(businessId, id);
    const ctx = await this.context(businessId);
    const token = signUnsubscribeToken({
      restaurantId: businessId,
      customerId: 'test',
      channel: 'email',
      campaignId: c.id,
    });
    const rendered = renderCampaignEmail({
      subject: `[Test] ${c.subject ?? ''}`,
      body: c.body,
      businessName: ctx.businessName,
      postalAddress: ctx.postalAddress ?? 'Postal address not set',
      accent: ctx.accent,
      unsubscribeUrl: unsubscribePageUrl(token),
    });
    await this.mail.send({
      to: viewer.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      fromName: ctx.fromName,
    });
    await this.audit(businessId, viewer.userId, 'campaign.test_send', id, {});
    return { sentTo: maskEmailAddress(viewer.email) };
  }

  // ── Settings ───────────────────────────────────────────────────────────

  async getSettings(businessId: string) {
    const ctx = await this.context(businessId);
    return {
      settings: ctx.settings,
      effectiveFromName: ctx.fromName,
      effectivePostalAddress: ctx.postalAddress,
      senderComplete: !!ctx.postalAddress?.trim(),
      timezone: ctx.timezone,
    };
  }

  async updateSettings(
    businessId: string,
    dto: UpdateCampaignSettingsDto,
    viewer: CustomerViewer,
  ) {
    const next: CampaignSendSettings = {
      sendWindow: { start: dto.sendWindow.start, end: dto.sendWindow.end },
      frequencyCap: {
        count: dto.frequencyCap.count,
        days: dto.frequencyCap.days,
      },
      dailyCap: dto.dailyCap,
      fromName: dto.fromName?.trim() || null,
      replyTo: dto.replyTo?.trim() || null,
      postalAddress: dto.postalAddress?.trim() || null,
    };
    const bad = campaignSettingsError(next);
    if (bad) {
      throw new UnprocessableEntityException({
        code: 'CAMPAIGN_SETTINGS_INVALID',
        message: 'These settings are outside what campaigns allow.',
        details: { field: bad },
      });
    }
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ settings: unknown }>>(
        Prisma.sql`SELECT settings FROM restaurants WHERE id = ${businessId} FOR UPDATE`,
      );
      const current = (rows[0]?.settings ?? {}) as Record<string, unknown>;
      await tx.restaurant.update({
        where: { id: businessId },
        data: { settings: { ...current, campaigns: next } as object },
      });
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: viewer.userId,
          action: 'campaign.settings_update',
          resource: 'business',
          resourceId: businessId,
          details: {
            sendWindow: next.sendWindow,
            frequencyCap: next.frequencyCap,
            dailyCap: next.dailyCap,
            fromName: !!next.fromName,
            replyTo: !!next.replyTo,
            postalAddress: !!next.postalAddress,
          } as object,
        },
      });
    });
    return this.getSettings(businessId);
  }

  private async audit(
    businessId: string,
    userId: string,
    action: string,
    id: string,
    details: object,
  ) {
    await this.prisma.auditLog
      .create({
        data: {
          restaurantId: businessId,
          userId,
          action,
          resource: 'campaign',
          resourceId: id,
          details,
        },
      })
      .catch(() => undefined);
  }
}

function emptyFigures() {
  return {
    recipients: 0,
    pending: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    deferred: 0,
    excludedAtSend: 0,
    cancelled: 0,
    failedProvider: 0,
    failedUnavailable: 0,
    failedUnknown: 0,
    excludedNoConsent: 0,
    excludedUnsubscribed: 0,
    excludedNoEmail: 0,
    excludedFrequencyCap: 0,
    excludedInactive: 0,
    opened: null as number | null,
  };
}

export { AUTO_RESUME_REASONS };
