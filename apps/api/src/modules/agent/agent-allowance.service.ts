import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  ASSISTANT_WARN_AT,
  USER_ROLES,
  allowanceStateOf,
  readAssistantSettings,
  type AllowanceState,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MailService } from 'src/modules/mail';
import { resolveEntitlement } from 'src/lib/billing/entitlement';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import {
  allowanceTimezone,
  nextLocalMidnight,
  periodFor,
  personLimitOf,
  type AllowancePeriod,
} from './allowance-period';

/**
 * The platform's per-person daily safety ceiling (BE-AI-06). Above the
 * owner's own limit: the tighter of the two applies. Unset = no ceiling.
 */
const PLATFORM_DAILY_ENV = 'AGENT_DAILY_MESSAGE_LIMIT';

/** What a successful reservation holds, so it can be released exactly. */
export interface AllowanceReservation {
  restaurantId: string;
  userId: string;
  sessionId: string;
  periodKey: string;
  /** Business-local calendar day the person counter was charged to. */
  day: string;
  /** Set once released, so a second release of the same turn is a no-op. */
  released?: boolean;
}

/**
 * Interactive-transaction bounds. The reservation queues on one row per
 * business; a busy business must wait its turn rather than fail at Prisma's
 * 2 s default.
 */
const TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;

/** The business half of `quota` (contract v1.8 §2). */
export interface BusinessQuota {
  state: AllowanceState;
  /** The period is a trial (it ends with the trial, not the month). */
  trial: boolean;
  /** When the allowance resets (exclusive end of the period). */
  periodStart: string;
  periodEnd: string;
  warnAt: number;
  /** Owners only (`canManage`). `limit` null = unlimited. */
  used?: number;
  limit?: number | null;
  /** Pack and comp messages added this period; owners only. */
  bonus?: number;
  /** Whole percent used, owners and managers; null when unlimited. */
  percent?: number | null;
}

export interface PersonQuota {
  used: number;
  limit: number;
  resetsAt: string;
}

export interface AgentQuota {
  business: BusinessQuota;
  person?: PersonQuota;
}

/** Who is asking, for what the quota may reveal (D6, D12). */
export type QuotaAudience = 'owner' | 'manager' | 'staff';

export function quotaAudienceOf(
  role: string,
  canManage: boolean,
): QuotaAudience {
  if (canManage) return 'owner';
  return role === USER_ROLES.MANAGER ? 'manager' : 'staff';
}

/** Row shape of the period counter as read under its lock. */
interface PeriodRow {
  used: number;
  plan_limit: number;
  bonus: number;
}

/**
 * The business assistant allowance (BE-AI-05) and the per-person daily limit
 * (BE-AI-06), metered atomically.
 *
 * One user turn is one message: a send, a regeneration, an edit-and-resend.
 * Approval continuations are free; a stopped or failed-mid-stream turn still
 * counts. The message is **reserved** before the model is called, inside one
 * transaction that row-locks the period counter, so twenty concurrent sends
 * at 999/1,000 produce exactly one accepted turn. A turn that fails before the
 * first provider call is released.
 */
@Injectable()
export class AgentAllowanceService {
  private readonly logger = new Logger(AgentAllowanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly mail?: MailService,
  ) {}

  /** `AGENT_DAILY_MESSAGE_LIMIT`, or null when unset or malformed. */
  platformDailyCeiling(): number | null {
    const raw = process.env[PLATFORM_DAILY_ENV];
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  /**
   * Reserve one message for a user turn, or refuse it with
   * `429 QUOTA_EXCEEDED` (`details.scope` = `business` | `person`).
   */
  async reserve(input: {
    restaurantId: string;
    userId: string;
    sessionId: string;
  }): Promise<AllowanceReservation> {
    const now = new Date();
    const { period, timezone, personLimit } = await this.context(
      input.restaurantId,
      now,
    );
    const day = formatDateOnlyInTz(now, timezone);

    const outcome = await this.prisma.$transaction(async (tx) => {
      // The period row is created lazily on its first turn, with the plan's
      // grant in the ledger beside it.
      const created = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO "ai_allowance_periods"
          ("id", "restaurant_id", "period_key", "period_start", "period_end", "plan_limit", "updated_at")
        VALUES (${randomUUID()}, ${input.restaurantId}, ${period.key}, ${period.start}, ${period.end}, ${period.planLimit}, NOW())
        ON CONFLICT ("restaurant_id", "period_key") DO NOTHING
        RETURNING "id"`;
      if (created.length) {
        await tx.aiAllowanceLedger.create({
          data: planGrant(input.restaurantId, period, period.planLimit, null),
        });
      }

      // The lock that makes the check and the increment one step: every
      // reservation for this business and period queues here.
      const [row] = await tx.$queryRaw<PeriodRow[]>`
        SELECT "used", "plan_limit", "bonus" FROM "ai_allowance_periods"
        WHERE "restaurant_id" = ${input.restaurantId} AND "period_key" = ${period.key}
        FOR UPDATE`;

      // An upgrade (or downgrade) mid-period applies at once.
      if (row.plan_limit !== period.planLimit) {
        await tx.$executeRaw`
          UPDATE "ai_allowance_periods" SET "plan_limit" = ${period.planLimit}, "updated_at" = NOW()
          WHERE "restaurant_id" = ${input.restaurantId} AND "period_key" = ${period.key}`;
        await tx.aiAllowanceLedger.create({
          data: planGrant(
            input.restaurantId,
            period,
            period.planLimit,
            row.plan_limit,
          ),
        });
      }

      const total = totalOf(period.planLimit, row.bonus);
      if (total !== null && row.used >= total) {
        throw quotaExceeded('business', period.end);
      }

      // The person's counter, conditionally: the ON CONFLICT update only
      // applies below the limit, so a full day returns no row.
      const charged = await tx.$queryRaw<{ messages: number }[]>`
        INSERT INTO "agent_usage_daily"
          ("id", "restaurant_id", "user_id", "date", "messages", "updated_at")
        VALUES (${randomUUID()}, ${input.restaurantId}, ${input.userId}, CAST(${day} AS date), 1, NOW())
        ON CONFLICT ("restaurant_id", "user_id", "date") DO UPDATE
          SET "messages" = "agent_usage_daily"."messages" + 1, "updated_at" = NOW()
          WHERE ${personLimit}::int IS NULL OR "agent_usage_daily"."messages" < ${personLimit}::int
        RETURNING "messages"`;
      if (!charged.length) {
        throw quotaExceeded('person', nextLocalMidnight(now, timezone));
      }

      await tx.$executeRaw`
        UPDATE "ai_allowance_periods" SET "used" = "used" + 1, "updated_at" = NOW()
        WHERE "restaurant_id" = ${input.restaurantId} AND "period_key" = ${period.key}`;
      await tx.aiAllowanceLedger.create({
        data: {
          restaurantId: input.restaurantId,
          periodKey: period.key,
          kind: 'consume',
          source: 'turn',
          messages: 1,
          userId: input.userId,
          sessionId: input.sessionId,
        },
      });
      return { used: row.used + 1, total };
    }, TX_OPTIONS);

    if (outcome.total !== null && outcome.total > 0) {
      this.warnOwnersIfCrossed(
        input.restaurantId,
        period,
        outcome.used,
        outcome.total,
      );
    }

    return {
      restaurantId: input.restaurantId,
      userId: input.userId,
      sessionId: input.sessionId,
      periodKey: period.key,
      day,
    };
  }

  /**
   * Give a reserved message back: the turn failed before the first provider
   * call (a regeneration target that vanished, a transcript that would not
   * convert). Never throws; a failed release is logged and the message stays
   * counted, which errs towards the platform rather than towards overshoot.
   */
  async release(reservation: AllowanceReservation): Promise<void> {
    if (reservation.released) return;
    reservation.released = true;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE "ai_allowance_periods" SET "used" = GREATEST("used" - 1, 0), "updated_at" = NOW()
          WHERE "restaurant_id" = ${reservation.restaurantId} AND "period_key" = ${reservation.periodKey}`;
        await tx.$executeRaw`
          UPDATE "agent_usage_daily" SET "messages" = GREATEST("messages" - 1, 0), "updated_at" = NOW()
          WHERE "restaurant_id" = ${reservation.restaurantId} AND "user_id" = ${reservation.userId}
            AND "date" = CAST(${reservation.day} AS date)`;
        await tx.aiAllowanceLedger.create({
          data: {
            restaurantId: reservation.restaurantId,
            periodKey: reservation.periodKey,
            kind: 'release',
            source: 'turn',
            messages: 1,
            userId: reservation.userId,
            sessionId: reservation.sessionId,
          },
        });
      }, TX_OPTIONS);
    } catch (err) {
      this.logger.error(
        `Failed to release an assistant message for business ${reservation.restaurantId}: ` +
          (err instanceof Error ? err.name : 'error'),
      );
    }
  }

  /**
   * Add messages to the current period (D9: packs are not sold yet; a
   * platform comp or a future pack webhook lands here). Ledger row and the
   * counter's `bonus` in one transaction.
   */
  async grant(input: {
    restaurantId: string;
    source: 'pack' | 'comp';
    messages: number;
    createdById?: string;
    note?: string;
  }): Promise<void> {
    if (!Number.isInteger(input.messages) || input.messages <= 0) {
      throw new HttpException(
        {
          code: 'BAD_REQUEST',
          message: 'A grant adds a positive whole number of messages.',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const now = new Date();
    const { period } = await this.context(input.restaurantId, now);
    await this.prisma.$transaction(async (tx) => {
      // Same lazy creation as `reserve`, with the plan's grant in the ledger,
      // so the ledger always reconciles to the counter.
      const created = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO "ai_allowance_periods"
          ("id", "restaurant_id", "period_key", "period_start", "period_end", "plan_limit", "updated_at")
        VALUES (${randomUUID()}, ${input.restaurantId}, ${period.key}, ${period.start}, ${period.end}, ${period.planLimit}, NOW())
        ON CONFLICT ("restaurant_id", "period_key") DO NOTHING
        RETURNING "id"`;
      if (created.length) {
        await tx.aiAllowanceLedger.create({
          data: planGrant(input.restaurantId, period, period.planLimit, null),
        });
      }
      // More messages re-arm the 80 % / 100 % notices for the new total.
      await tx.$executeRaw`
        UPDATE "ai_allowance_periods"
          SET "bonus" = "bonus" + ${input.messages}, "warned_80_at" = NULL,
              "warned_100_at" = NULL, "updated_at" = NOW()
        WHERE "restaurant_id" = ${input.restaurantId} AND "period_key" = ${period.key}`;
      await tx.aiAllowanceLedger.create({
        data: {
          restaurantId: input.restaurantId,
          periodKey: period.key,
          kind: 'grant',
          source: input.source,
          messages: input.messages,
          createdById: input.createdById ?? null,
          note: input.note ?? null,
        },
      });
    }, TX_OPTIONS);
  }

  /**
   * The `quota` block for `/status` and `/usage`, trimmed to the audience:
   * owners get the numbers, managers a percentage, staff only the state and
   * the reset date (D6). Never money (D12).
   */
  async quota(
    restaurantId: string,
    userId: string,
    audience: QuotaAudience,
  ): Promise<AgentQuota> {
    const now = new Date();
    const { period, timezone, personLimit } = await this.context(
      restaurantId,
      now,
    );
    const day = formatDateOnlyInTz(now, timezone);
    const [row, personRow] = await Promise.all([
      this.prisma.aiAllowancePeriod.findUnique({
        where: {
          restaurantId_periodKey: { restaurantId, periodKey: period.key },
        },
        select: { used: true, bonus: true },
      }),
      personLimit === null
        ? Promise.resolve<{ messages: number } | null>(null)
        : this.prisma.agentUsageDaily.findUnique({
            where: {
              restaurantId_userId_date: {
                restaurantId,
                userId,
                date: new Date(`${day}T00:00:00.000Z`),
              },
            },
            select: { messages: true },
          }),
    ]);
    const used = row?.used ?? 0;
    const bonus = row?.bonus ?? 0;
    const total = totalOf(period.planLimit, bonus);

    const business: BusinessQuota = {
      state: allowanceStateOf(used, total),
      trial: period.key.startsWith('trial:'),
      periodStart: period.start.toISOString(),
      periodEnd: period.end.toISOString(),
      warnAt: ASSISTANT_WARN_AT,
    };
    if (audience !== 'staff') {
      business.percent =
        total === null
          ? null
          : total === 0
            ? 100
            : Math.min(100, Math.floor((used / total) * 100));
    }
    if (audience === 'owner') {
      business.used = used;
      business.limit = total === null ? null : period.planLimit;
      business.bonus = bonus;
    }

    return {
      business,
      ...(personLimit === null
        ? {}
        : {
            person: {
              used: personRow?.messages ?? 0,
              limit: personLimit,
              resetsAt: nextLocalMidnight(now, timezone).toISOString(),
            },
          }),
    };
  }

  /** The allowance as the Features page states it (owners). */
  async planAllowance(restaurantId: string): Promise<{
    limit: number | null;
    trial: boolean;
    planName: string;
    periodStart: string;
    periodEnd: string;
  }> {
    const now = new Date();
    const { period, entitlement } = await this.context(restaurantId, now);
    return {
      limit: period.planLimit === -1 ? null : period.planLimit,
      trial: period.key.startsWith('trial:'),
      planName: entitlement.plan.displayName,
      periodStart: period.start.toISOString(),
      periodEnd: period.end.toISOString(),
    };
  }

  /** The business's timezone, current period and per-person limit. */
  private async context(restaurantId: string, now: Date) {
    const [entitlement, restaurant] = await Promise.all([
      resolveEntitlement(this.prisma, restaurantId, now),
      this.prisma.restaurant.findUnique({
        where: { id: restaurantId },
        select: { timezone: true, settings: true },
      }),
    ]);
    const timezone = allowanceTimezone(restaurant?.timezone);
    const period = periodFor(entitlement, timezone, now);
    const settings = readAssistantSettings(
      (restaurant?.settings as Record<string, unknown> | null)?.assistant,
    );
    const personLimit = personLimitOf(
      settings.dailyLimitPerPerson,
      this.platformDailyCeiling(),
    );
    return { entitlement, period, timezone, personLimit };
  }

  /**
   * Email the owners when a reservation crosses 80 % or 100 % of the period,
   * once each per period: the conditional update claims the threshold, so
   * concurrent turns crossing it together send one email. Best-effort, after
   * the commit; `MAIL_DELIVERY=off` suppresses the send.
   */
  private warnOwnersIfCrossed(
    restaurantId: string,
    period: AllowancePeriod,
    used: number,
    total: number,
  ): void {
    const threshold: 80 | 100 | null =
      used >= total ? 100 : used / total >= ASSISTANT_WARN_AT ? 80 : null;
    if (threshold === null) return;
    void (async () => {
      try {
        const claimed =
          threshold === 100
            ? await this.prisma.$executeRaw`
                UPDATE "ai_allowance_periods" SET "warned_100_at" = NOW(),
                  "warned_80_at" = COALESCE("warned_80_at", NOW())
                WHERE "restaurant_id" = ${restaurantId} AND "period_key" = ${period.key}
                  AND "warned_100_at" IS NULL`
            : await this.prisma.$executeRaw`
                UPDATE "ai_allowance_periods" SET "warned_80_at" = NOW()
                WHERE "restaurant_id" = ${restaurantId} AND "period_key" = ${period.key}
                  AND "warned_80_at" IS NULL`;
        if (claimed !== 1) return;
        await this.emailOwners(restaurantId, period, threshold, used, total);
      } catch (err) {
        this.logger.warn(
          `Allowance notice for business ${restaurantId} not sent: ` +
            (err instanceof Error ? err.name : 'error'),
        );
      }
    })();
  }

  private async emailOwners(
    restaurantId: string,
    period: AllowancePeriod,
    threshold: 80 | 100,
    used: number,
    total: number,
  ): Promise<void> {
    if (!this.mail) return;
    const [business, owners] = await Promise.all([
      this.prisma.restaurant.findUnique({
        where: { id: restaurantId },
        select: { name: true, slug: true, type: true, timezone: true },
      }),
      this.prisma.businessUser.findMany({
        where: {
          restaurantId,
          role: USER_ROLES.RESTAURANT_OWNER,
          status: 'active',
        },
        select: { user: { select: { id: true, email: true } } },
      }),
    ]);
    if (!business) return;
    const resets = formatResetDate(
      period.end,
      allowanceTimezone(business.timezone),
    );
    const url = `${primaryFrontendUrl()}/${business.type}/${business.slug}/settings/assistant-usage`;
    const notice =
      threshold === 100
        ? {
            subject: `${business.name}: this month's assistant messages are used up`,
            preheader: `The assistant is paused until ${resets}.`,
            heading: 'The assistant allowance is used up',
            paragraphs: [
              `${business.name} has used all ${total.toLocaleString('en-IN')} assistant messages for this period.`,
              `Nobody in the business can send the assistant a new question until it resets on ${resets}. Past conversations stay readable.`,
            ],
          }
        : {
            subject: `${business.name}: 80% of this month's assistant messages used`,
            preheader: `${(total - used).toLocaleString('en-IN')} messages left until ${resets}.`,
            heading: 'Most of the assistant allowance is used',
            paragraphs: [
              `${business.name} has used ${used.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')} assistant messages for this period.`,
              `When they run out, the assistant pauses until the allowance resets on ${resets}.`,
            ],
          };
    for (const owner of owners) {
      const email = owner.user?.email;
      const ownerId = owner.user?.id;
      if (!email || !ownerId) continue;
      await this.mail
        .sendBillingNotice(
          email,
          { ...notice, actions: [{ label: 'View assistant usage', url }] },
          // The user id, not the address: keys surface in provider logs.
          `assistant-allowance:${restaurantId}:${period.key}:${threshold}:${ownerId}`,
        )
        .catch((err: unknown) => {
          this.logger.warn(
            `Allowance notice to an owner of ${restaurantId} failed: ` +
              (err instanceof Error ? err.name : 'error'),
          );
        });
    }
  }
}

/** Plan limit plus grants; null when the plan is unlimited. */
export function totalOf(planLimit: number, bonus: number): number | null {
  return planLimit === -1 ? null : planLimit + bonus;
}

function planGrant(
  restaurantId: string,
  period: AllowancePeriod,
  limit: number,
  previous: number | null,
) {
  // Unlimited carries no count; a change records the difference.
  const messages =
    limit === -1
      ? 0
      : previous === null || previous === -1
        ? limit
        : limit - previous;
  return {
    restaurantId,
    periodKey: period.key,
    kind: 'grant',
    source: 'plan',
    messages,
    note:
      previous === null
        ? limit === -1
          ? 'unlimited'
          : null
        : `plan changed: ${previous} -> ${limit}`,
  };
}

export function quotaExceeded(
  scope: 'business' | 'person',
  resetsAt: Date,
): HttpException {
  return new HttpException(
    {
      code: 'QUOTA_EXCEEDED',
      message:
        scope === 'business'
          ? "This period's assistant allowance for the business is used up."
          : "You've used your assistant messages for today. More at midnight.",
      details: { scope, resetsAt: resetsAt.toISOString() },
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/** "1 Nov" in the business timezone (en-IN). */
export function formatResetDate(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: timezone,
  }).format(instant);
}
