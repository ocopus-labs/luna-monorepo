import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  PUSH_EVENTS,
  PUSH_LIMITS,
  USER_ROLES,
  type PushChannel,
} from '@ocopus/domain';
import type Redis from 'ioredis';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { decryptField, isCiphertextEnvelope } from 'src/lib/crypto';
import { isUserBanned } from 'src/lib/common/utils/business-membership.util';
import { dailySummaryPushKey } from 'src/lib/events/push.events';
import { PRODUCT_NAME } from 'src/lib/branding/brand';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import {
  formatDateOnlyInTz,
  wallClockMinutesOf,
} from 'src/lib/common/utils/date.util';
import { isOpenNow } from 'src/modules/account/account.util';
import { PushConfigService } from './config/push-config.service';
import {
  DAY_MS,
  HOUR_MS,
  RedisPushCounterStore,
  capKeys,
  pushCounterRedis,
  type PushCounterStore,
} from './push-caps';
import {
  buildCapSummaryContent,
  buildPushContent,
  type PushBusinessRef,
  type PushContent,
  type PushContext,
} from './push-payload';
import { loadStaffLocales } from 'src/lib/i18n/recipients';
import type { ServerLocale } from 'src/lib/i18n/locale';
import {
  perUserCapDecision,
  resolveRecipients,
  type RecipientOrder,
  type RecipientSubscription,
} from './push-recipients';
import {
  PUSH_SEND_QUEUE,
  pushJobId,
  type PushFanoutJob,
  type PushSendJob,
} from './push-queues';
import type { PushTarget, SendOutcome } from './senders/push-sender';

/** A transient send failure: BullMQ retries the job with backoff. */
export class RetryablePushError extends Error {
  constructor(readonly reason: string) {
    super(`retryable push failure: ${reason}`);
    this.name = 'RetryablePushError';
  }
}

export interface FanoutResult {
  status: 'sent' | 'skipped';
  reason?: string;
  queued: number;
  byChannel?: Partial<Record<PushChannel, number>>;
}

/** Per-channel counters (native-apps-brief §6.7); read by tests and logs. */
export class PushMetrics {
  readonly counts = new Map<string, number>();
  bump(name: string, labels: Record<string, string>): void {
    const key = `${name}{${Object.entries(labels)
      .map(([k, v]) => `${k}=${v}`)
      .join(',')}}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }
  get(key: string): number {
    return this.counts.get(key) ?? 0;
  }
}

/**
 * Subscriptions that may show this business's alerts: a browser (no
 * device), or an app on a live device that is personal or paired to this
 * very business. A shared till paired to business X never shows business
 * Y's alerts, even when a member of both signs in on it (review M2/M3).
 */
export function deviceAllowedFor(businessId: string) {
  return {
    OR: [
      { deviceId: null },
      {
        device: {
          revokedAt: null,
          OR: [{ kind: 'personal' }, { restaurantId: businessId }],
        },
      },
    ],
  };
}

/** Shift-bound events for STAFF (D-B5). */
const SHIFT_EVENTS = new Set(['qr_waiting', 'order_ready', 'waiter_call']);

/** Items in `order.items`, by quantity where present (never names or prices). */
function itemCountOf(items: unknown): number | undefined {
  if (!Array.isArray(items)) return undefined;
  return items.reduce<number>((n, it) => {
    if (
      it &&
      typeof it === 'object' &&
      (it as { status?: unknown }).status === 'cancelled'
    ) {
      return n;
    }
    const q = Number((it as { quantity?: unknown })?.quantity);
    return n + (Number.isFinite(q) && q > 0 ? q : 1);
  }, 0);
}

function orderLabelOf(o: {
  dailyNumber: number | null;
  orderNumber: string;
}): string {
  if (o.dailyNumber) return String(o.dailyNumber);
  const parts = o.orderNumber.split('-');
  return parts[parts.length - 1] || o.orderNumber;
}

/**
 * The push fan-out and delivery (pwa-brief §6.1 / §6.3, native-apps-brief
 * §6.2–6.4). `fanOut` runs in the `push-fanout` worker: it re-reads the
 * business and the event's facts (tenant-scoped), resolves recipients from
 * live membership, applies the caps and queues one `push-send` job per
 * device. `deliver` runs in the `push-send` worker: it decrypts one
 * subscription, calls that channel's sender and records the outcome
 * (success, prune, retry, failure count).
 *
 * Logging (D-B13): one `notification_logs` row per fan-out with counts,
 * never per device and never the endpoint or token.
 */
@Injectable()
export class PushDispatchService implements OnModuleDestroy {
  private readonly logger = new Logger(PushDispatchService.name);
  readonly metrics = new PushMetrics();
  private redis: Redis | null = null;
  private counters: PushCounterStore;

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushConfigService,
    @InjectQueue(PUSH_SEND_QUEUE)
    private readonly sendQueue: Queue<PushSendJob>,
  ) {
    this.redis = pushCounterRedis();
    this.counters = new RedisPushCounterStore(this.redis);
  }

  /** Test seam. */
  setCounterStore(store: PushCounterStore): void {
    this.counters = store;
  }

  async onModuleDestroy(): Promise<void> {
    const r = this.redis;
    this.redis = null;
    if (r) await r.quit().catch(() => r.disconnect());
  }

  private origin(): string {
    return primaryFrontendUrl();
  }

  // ── Fan-out ─────────────────────────────────────────────────────────────

  async fanOut(
    job: PushFanoutJob,
    dedupeKey: string,
    now = new Date(),
  ): Promise<FanoutResult> {
    if (!this.push.enabled)
      return { status: 'skipped', reason: 'push_off', queued: 0 };
    const info = PUSH_EVENTS[job.event];

    const business = await this.prisma.restaurant.findUnique({
      where: { id: job.businessId },
      select: {
        id: true,
        name: true,
        type: true,
        slug: true,
        timezone: true,
        status: true,
        enabledFeatures: true,
        settings: true,
      },
    });
    if (!business || business.status !== 'active') {
      return { status: 'skipped', reason: 'business_inactive', queued: 0 };
    }
    if (info.feature && !business.enabledFeatures.includes(info.feature)) {
      return { status: 'skipped', reason: 'feature_off', queued: 0 };
    }
    const ref: PushBusinessRef = {
      id: business.id,
      name: business.name,
      type: business.type,
      slug: business.slug,
    };
    const tz = business.timezone || 'UTC';

    // E7 goes once per business day, whatever re-emits it (scheduler runs,
    // the push-only path): a durable marker in notification_logs plus a
    // Redis first-hit, which outlive the queue's removeOnComplete window.
    const dedupe =
      job.event === 'daily_summary' && job.businessDay
        ? dailySummaryPushKey(business.id, job.businessDay)
        : null;
    if (dedupe) {
      const sent = await this.prisma.notificationLog.findFirst({
        where: {
          restaurantId: business.id,
          type: 'push',
          metadata: { path: ['dedupe'], equals: dedupe },
        },
        select: { id: true },
      });
      const first = await this.counters.incrBy(dedupe, 1, 2 * DAY_MS);
      if (sent || (first !== null && first > 1)) {
        return { status: 'skipped', reason: 'already_sent', queued: 0 };
      }
    }

    const loaded = await this.loadContext(job, ref, tz, now);
    if (!loaded) return { status: 'skipped', reason: 'stale', queued: 0 };
    const { ctx, order } = loaded;

    const memberRows = await this.prisma.businessUser.findMany({
      where: {
        restaurantId: business.id,
        status: 'active',
        role: { in: [...info.roles] },
      },
      select: {
        userId: true,
        role: true,
        permissions: true,
        user: { select: { banned: true, banExpires: true } },
      },
    });
    // A platform ban leaves memberships alone; it must still stop alerts
    // (the same rule as BusinessAccessGuard, banExpires included).
    const members = memberRows
      .filter((m) => !isUserBanned(m.user, now))
      .map(({ userId, role, permissions }) => ({ userId, role, permissions }));
    if (!members.length)
      return { status: 'skipped', reason: 'no_members', queued: 0 };

    const channels = this.push.channels();
    const subs = await this.prisma.pushSubscription.findMany({
      where: {
        userId: { in: members.map((m) => m.userId) },
        disabledAt: null,
        channel: {
          in: (Object.keys(channels) as PushChannel[]).filter(
            (c) => channels[c],
          ),
        },
        businesses: { some: { restaurantId: business.id, enabled: true } },
        ...deviceAllowedFor(business.id),
      },
      select: {
        id: true,
        userId: true,
        channel: true,
        businesses: {
          where: { restaurantId: business.id },
          select: {
            enabled: true,
            events: true,
            quietStart: true,
            quietEnd: true,
          },
        },
      },
    });
    const subscriptions: RecipientSubscription[] = subs.map((s) => ({
      id: s.id,
      userId: s.userId,
      channel: s.channel as PushChannel,
      prefs: s.businesses[0]
        ? {
            enabled: s.businesses[0].enabled,
            events: s.businesses[0].events as Record<string, unknown>,
            quietStart: s.businesses[0].quietStart,
            quietEnd: s.businesses[0].quietEnd,
          }
        : null,
    }));
    if (!subscriptions.length)
      return { status: 'skipped', reason: 'no_devices', queued: 0 };

    // D-B5: STAFF get shift-bound events only while clocked in, or within
    // opening hours when the business hasn't used clock-in for 30 days.
    let onShift = new Set<string>();
    let openingHoursFallback: boolean | null = null;
    const staff = members
      .filter((m) => m.role === USER_ROLES.STAFF)
      .map((m) => m.userId);
    if (staff.length && SHIFT_EVENTS.has(job.event)) {
      const since = new Date(
        now.getTime() - PUSH_LIMITS.shiftLookbackDays * DAY_MS,
      );
      const usesClock = await this.prisma.staffShift.count({
        where: { restaurantId: business.id, clockInAt: { gte: since } },
      });
      if (usesClock > 0) {
        const open = await this.prisma.staffShift.findMany({
          where: {
            restaurantId: business.id,
            status: 'active',
            clockOutAt: null,
            userId: { in: staff },
          },
          select: { userId: true },
        });
        onShift = new Set(open.map((s) => s.userId));
      } else {
        const settings = (business.settings ?? {}) as {
          businessHours?: unknown;
        };
        openingHoursFallback = isOpenNow(
          settings.businessHours as Parameters<typeof isOpenNow>[0],
          tz,
          now,
        );
      }
    }

    const recipients = resolveRecipients({
      event: job.event,
      members,
      subscriptions,
      order,
      actorUserId: job.actorUserId ?? null,
      onShiftUserIds: onShift,
      openingHoursFallback,
      localMinutes: wallClockMinutesOf(now, tz),
    });
    if (!recipients.length)
      return { status: 'skipped', reason: 'no_recipients', queued: 0 };

    // Per-business brake (pwa-brief §6.3 step 7).
    const businessCount = await this.counters.incrBy(
      capKeys.business(business.id),
      recipients.length,
      HOUR_MS,
    );
    if (
      businessCount !== null &&
      businessCount > PUSH_LIMITS.perBusinessPerHour
    ) {
      this.logger.warn(
        `Push cap: business ${business.id} is over ${PUSH_LIMITS.perBusinessPerHour}/h; ${job.event} dropped`,
      );
      return { status: 'skipped', reason: 'business_cap', queued: 0 };
    }

    const byUser = new Map<string, typeof recipients>();
    for (const r of recipients)
      byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r]);
    // Each person's language (their choice → the business default → en;
    // i18n PR 5). The copy changes, never what a push may carry.
    const locales = await loadStaffLocales(
      this.prisma,
      [...byUser.keys()],
      business.id,
    );
    const contentByLocale = new Map<ServerLocale, PushContent>();
    const contentFor = (locale: ServerLocale): PushContent => {
      let c = contentByLocale.get(locale);
      if (!c) {
        c = buildPushContent(ctx, this.origin(), now, locale);
        contentByLocale.set(locale, c);
      }
      return c;
    };
    // The log row keeps the English copy (staff history reads it).
    const content = contentFor('en');

    const jobs: { name: string; data: PushSendJob; opts: { jobId: string } }[] =
      [];
    let summaries = 0;
    let dropped = 0;
    const queuedUsers = new Set<string>();
    for (const [userId, devices] of byUser) {
      // Per user per business per hour, counted once per fan-out.
      const n = await this.counters.incrBy(
        capKeys.user(business.id, userId),
        1,
        HOUR_MS,
      );
      const decision = perUserCapDecision(n);
      if (decision === 'drop') {
        dropped += 1;
        continue;
      }
      const locale = locales.get(userId) ?? 'en';
      const sent =
        decision === 'summary'
          ? buildCapSummaryContent(
              ref,
              process.env.APP_NAME || PRODUCT_NAME,
              this.origin(),
              now,
              locale,
            )
          : contentFor(locale);
      if (decision === 'summary') summaries += 1;
      queuedUsers.add(userId);
      for (const d of devices) {
        jobs.push({
          name: 'send',
          data: {
            subscriptionId: d.subscriptionId,
            userId,
            businessId: business.id,
            content: sent,
          },
          opts: { jobId: pushJobId(dedupeKey, d.subscriptionId) },
        });
      }
    }
    if (jobs.length) await this.sendQueue.addBulk(jobs);

    const byChannel: Partial<Record<PushChannel, number>> = {};
    const channelOf = new Map(
      recipients.map((r) => [r.subscriptionId, r.channel]),
    );
    for (const j of jobs) {
      const ch = channelOf.get(j.data.subscriptionId);
      if (ch) byChannel[ch] = (byChannel[ch] ?? 0) + 1;
    }
    await this.prisma.notificationLog
      .create({
        data: {
          restaurantId: business.id,
          type: 'push',
          channel: 'push',
          recipient: `${jobs.length} devices`,
          subject: content.title,
          body: content.body,
          status: 'queued',
          metadata: {
            event: job.event,
            eventId: info.id,
            devices: jobs.length,
            users: byUser.size - dropped,
            byChannel,
            capSummaries: summaries,
            capDropped: dropped,
            ...(dedupe && { dedupe }),
            // Owner home's 7-day alerts list reads the caller's own pushes
            // (NAT-08): the users the push was queued for (not dropped by
            // the cap) and the in-app path the tap opens.
            userIds: [...queuedUsers],
            path: content.path,
          },
        },
      })
      .catch((err: unknown) =>
        this.logger.warn(
          `Push log failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        ),
      );

    return { status: 'sent', queued: jobs.length, byChannel };
  }

  /**
   * The event's facts, read tenant-scoped, copied field by field into the
   * money-free context. Null when the event is stale (the order was decided
   * already, the call answered), so nothing is sent.
   */
  private async loadContext(
    job: PushFanoutJob,
    business: PushBusinessRef,
    tz: string,
    now: Date,
  ): Promise<{ ctx: PushContext; order: RecipientOrder | null } | null> {
    const base: PushContext = { event: job.event, business };
    switch (job.event) {
      case 'qr_waiting':
      case 'manager_approval':
      case 'order_ready': {
        if (!job.orderId) return null;
        const o = await this.prisma.order.findFirst({
          where: {
            id: job.orderId,
            restaurantId: business.id,
            deletedAt: null,
          },
          select: {
            id: true,
            status: true,
            orderSource: true,
            orderType: true,
            staffId: true,
            acceptedById: true,
            dailyNumber: true,
            orderNumber: true,
            tableNumber: true,
            items: true,
            createdAt: true,
          },
        });
        if (!o) return null;
        const order: RecipientOrder = {
          orderSource: o.orderSource,
          orderType: o.orderType,
          staffId: o.staffId,
          acceptedById: o.acceptedById,
        };
        const ctx: PushContext = {
          ...base,
          orderId: o.id,
          orderLabel: orderLabelOf(o),
          tableLabel: o.tableNumber ? `Table ${o.tableNumber}` : null,
          itemCount: itemCountOf(o.items),
        };
        if (job.event === 'order_ready') {
          if (o.status === 'cancelled' || o.status === 'refunded') return null;
          return { ctx, order };
        }
        if (o.status !== 'pending_approval') return null;
        if (job.event === 'qr_waiting') {
          ctx.waitingCount = await this.prisma.order.count({
            where: {
              restaurantId: business.id,
              status: 'pending_approval',
              orderSource: 'customer_qr',
              deletedAt: null,
            },
          });
        } else if (job.escalation) {
          ctx.waitingMinutes = Math.max(
            1,
            Math.round((now.getTime() - o.createdAt.getTime()) / 60_000),
          );
        } else {
          ctx.online = o.orderSource !== 'customer_qr';
        }
        return { ctx, order };
      }
      case 'count_variance': {
        if (!job.countId) return null;
        const c = await this.prisma.stockCount.findFirst({
          where: { id: job.countId, restaurantId: business.id },
          select: { id: true, number: true },
        });
        if (!c) return null;
        return {
          ctx: { ...base, countId: c.id, countNumber: c.number },
          order: null,
        };
      }
      case 'low_stock': {
        const rows = await this.prisma.catalogStockState.findMany({
          where: {
            restaurantId: business.id,
            state: { in: ['low', 'out'] },
            limitingItemId: { not: null },
            updatedAt: { gte: new Date(now.getTime() - 30 * 60_000) },
          },
          select: { limitingItemId: true },
        });
        const ids = [...new Set(rows.map((r) => r.limitingItemId))].filter(
          (id): id is string => !!id,
        );
        if (!ids.length) return null;
        const day = formatDateOnlyInTz(now, tz);
        const fresh: string[] = [];
        for (const id of ids) {
          // At most once per item per business day (pwa-brief §6.2 E5).
          const n = await this.counters.incrBy(
            capKeys.lowStockItem(business.id, id, day),
            1,
            DAY_MS,
          );
          if (n === null || n === 1) fresh.push(id);
        }
        if (!fresh.length) return null;
        const items = await this.prisma.inventoryItem.findMany({
          where: { restaurantId: business.id, id: { in: fresh } },
          select: { name: true },
          orderBy: { name: 'asc' },
        });
        if (!items.length) return null;
        return {
          ctx: { ...base, lowItems: items.map((i) => i.name) },
          order: null,
        };
      }
      case 'waiter_call': {
        if (!job.requestId) return null;
        const r = await this.prisma.serviceRequest.findFirst({
          where: { id: job.requestId, restaurantId: business.id },
          select: { id: true, type: true, status: true, tableId: true },
        });
        if (!r || r.status !== 'open') return null;
        const table = await this.prisma.table.findFirst({
          where: { id: r.tableId, restaurantId: business.id },
          select: { displayName: true, tableNumber: true },
        });
        return {
          ctx: {
            ...base,
            requestId: r.id,
            requestKind:
              (['waiter', 'bill', 'water'] as const).find(
                (t) => t === r.type,
              ) ?? 'waiter',
            tableLabel: table
              ? table.displayName || `Table ${table.tableNumber}`
              : null,
          },
          order: null,
        };
      }
      case 'daily_summary':
        return { ctx: { ...base, businessDay: job.businessDay }, order: null };
      case 'device_attention': {
        if (!job.deviceId) return null;
        let d = await this.prisma.device.findFirst({
          where: {
            id: job.deviceId,
            restaurantId: business.id,
            revokedAt: null,
          },
          select: { name: true },
        });
        // OFF-07: an owner's or manager's own device (no business on the row)
        // that synced offline sales for this business (OFF-04b). Its name is
        // the person's own (often an OS hostname) and lock screens are
        // public, so the push says "A manager's own device" instead.
        if (!d && job.deviceIssue === 'offline_over_limit') {
          const synced = await this.prisma.syncCommand.findFirst({
            where: { restaurantId: business.id, deviceId: job.deviceId },
            select: { deviceId: true },
          });
          const own = synced
            ? await this.prisma.device.findFirst({
                where: {
                  id: job.deviceId,
                  restaurantId: null,
                  revokedAt: null,
                },
                select: { id: true },
              })
            : null;
          d = own ? { name: 'A manager’s own device' } : null;
        }
        if (!d) return null;
        return {
          ctx: {
            ...base,
            deviceName: d.name,
            deviceIssue: job.deviceIssue ?? 'outbox_needs_review',
          },
          order: null,
        };
      }
      case 'approval_request': {
        // BE-NAT-01: only a request still waiting is worth a push.
        if (!job.requestId) return null;
        const r = await this.prisma.managerApprovalRequest.findFirst({
          where: {
            id: job.requestId,
            restaurantId: business.id,
            status: 'pending',
            expiresAt: { gt: now },
          },
          select: { id: true },
        });
        if (!r) return null;
        return { ctx: { ...base, requestId: r.id }, order: null };
      }
    }
  }

  // ── Delivery ────────────────────────────────────────────────────────────

  /**
   * One device. Throws {@link RetryablePushError} on a transient failure so
   * BullMQ retries; on the last attempt the failure is recorded instead.
   */
  async deliver(
    job: PushSendJob,
    attempt: { made: number; max: number },
  ): Promise<SendOutcome['kind'] | 'skipped'> {
    // Re-check access at send time (the fan-out may be seconds old): the
    // subscription is still this user's and enabled, its device isn't revoked
    // (or paired to another business), the business is still on there, and
    // the user is still an active, non-banned member.
    const sub = await this.prisma.pushSubscription.findFirst({
      where: {
        id: job.subscriptionId,
        userId: job.userId,
        disabledAt: null,
        ...(job.businessId
          ? {
              ...deviceAllowedFor(job.businessId),
              businesses: {
                some: { restaurantId: job.businessId, enabled: true },
              },
            }
          : { OR: [{ deviceId: null }, { device: { revokedAt: null } }] }),
      },
    });
    if (!sub) return 'skipped';
    if (job.businessId) {
      const member = await this.prisma.businessUser.findFirst({
        where: {
          restaurantId: job.businessId,
          userId: job.userId,
          status: 'active',
        },
        select: { user: { select: { banned: true, banExpires: true } } },
      });
      if (!member || isUserBanned(member.user)) return 'skipped';
    }
    const channel = sub.channel as PushChannel;
    const sender = this.push.sender(channel);
    if (!sender.enabled) return 'skipped';

    const target = this.targetOf(sub);
    if (!target) {
      // Undecryptable (key rotated without migration): the row is useless.
      await this.prisma.pushSubscription.deleteMany({
        where: { id: sub.id, userId: sub.userId },
      });
      this.metrics.bump('push_pruned', { channel });
      return 'prune';
    }

    const outcome = await sender.send(target, job.content);
    const now = new Date();
    switch (outcome.kind) {
      case 'sent':
        this.metrics.bump('push_sent', { channel });
        await this.prisma.pushSubscription.updateMany({
          where: { id: sub.id, userId: sub.userId },
          data: { lastSuccessAt: now, failureCount: 0 },
        });
        return 'sent';
      case 'prune':
        this.metrics.bump('push_pruned', { channel });
        this.logger.log(
          `Push subscription ${sub.id} pruned (${outcome.reason})`,
        );
        await this.prisma.pushSubscription.deleteMany({
          where: { id: sub.id, userId: sub.userId },
        });
        return 'prune';
      case 'drop':
        this.metrics.bump('push_failed', { channel, status: 'drop' });
        this.logger.error(`Push to ${sub.id} dropped: ${outcome.reason}`);
        return 'drop';
      case 'retry':
        if (attempt.made + 1 < attempt.max) {
          throw new RetryablePushError(outcome.reason);
        }
        await this.recordFailure(
          sub.id,
          sub.userId,
          sub.failureCount,
          channel,
          outcome.reason,
          now,
        );
        return 'retry';
      case 'failed':
        await this.recordFailure(
          sub.id,
          sub.userId,
          sub.failureCount,
          channel,
          outcome.reason,
          now,
        );
        return 'failed';
    }
  }

  private async recordFailure(
    id: string,
    userId: string,
    previous: number,
    channel: PushChannel,
    reason: string,
    now: Date,
  ): Promise<void> {
    this.metrics.bump('push_failed', {
      channel,
      status: reason.split(' ')[1] ?? 'error',
    });
    const failures = previous + 1;
    const disable = failures >= PUSH_LIMITS.disableAfterFailures;
    if (disable) {
      this.logger.error(
        `Push subscription ${id} disabled after ${failures} failures (${reason}); check the ${channel} credentials`,
      );
    } else {
      this.logger.warn(`Push to ${id} failed (${reason})`);
    }
    await this.prisma.pushSubscription.updateMany({
      where: { id, userId },
      data: {
        failureCount: failures,
        lastFailureAt: now,
        ...(disable && { disabledAt: now }),
      },
    });
  }

  private targetOf(sub: {
    channel: string;
    endpoint: string | null;
    p256dh: string | null;
    auth: string | null;
    tokenCiphertext: string | null;
  }): PushTarget | null {
    if (sub.channel === 'webpush') {
      const endpoint = sub.endpoint ? decryptField(sub.endpoint) : '';
      const auth = sub.auth ? decryptField(sub.auth) : '';
      if (!endpoint || !auth || !sub.p256dh || !endpoint.startsWith('https://'))
        return null;
      if (isCiphertextEnvelope(auth)) return null;
      return { channel: 'webpush', endpoint, p256dh: sub.p256dh, auth };
    }
    const token = sub.tokenCiphertext ? decryptField(sub.tokenCiphertext) : '';
    // Still an envelope = it didn't decrypt (dev, wrong key): unusable.
    if (!token || isCiphertextEnvelope(token)) return null;
    return sub.channel === 'apns'
      ? { channel: 'apns', token }
      : { channel: 'fcm', token };
  }
}
