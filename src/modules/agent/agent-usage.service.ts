import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  dateOnlyKeyInTz,
  formatDateOnlyInTz,
  startOfDayOffsetInTz,
} from 'src/lib/common/utils/date.util';
import type { UsageQueryDto } from './dto';

/**
 * Per-operator daily message cap.
 *
 * Read from the environment rather than a plan tier because no tier currently
 * carries an assistant allowance, and inventing one here would put a number in
 * the code that billing has never agreed to. Unset means unlimited, which is
 * also what `/status` reports by omitting `quota` entirely — the UI then shows
 * no counter rather than a misleading one.
 */
const LIMIT_ENV = 'AGENT_DAILY_MESSAGE_LIMIT';

export interface AgentUsageSummary {
  messagesUsed: number;
  /** `null` means the cap is unlimited; the field is present, the ceiling isn't. */
  messagesLimit: number | null;
}

export interface RecordUsageInput {
  restaurantId: string;
  userId: string;
  promptTokens: number;
  completionTokens: number;
}

/** How far back `GET /usage` looks when the caller names no range. */
const DEFAULT_RANGE_DAYS = 30;

/** Ceiling on a requested range, so one call cannot scan a year of rollups. */
const MAX_RANGE_DAYS = 366;

export interface UsageDay {
  /** Business-local calendar day, `YYYY-MM-DD`. */
  date: string;
  messages: number;
  tokens: number;
  costMinor: number;
}

/** Contract shape (docs/contracts/agent-api.md §5). */
export interface UsageReport {
  scope: 'me' | 'business';
  from: string;
  to: string;
  totals: {
    messages: number;
    tokens: number;
    costMinor: number;
    currency: string;
  };
  daily: UsageDay[];
  quota?: { messagesLimit: number | null; resetsAt: string };
}

@Injectable()
export class AgentUsageService {
  private readonly logger = new Logger(AgentUsageService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * The configured ceiling, or `null` when quotas are off.
   *
   * Read per call rather than cached at construction so a deployment can change
   * it without a restart, and because a malformed value must not be baked in.
   */
  limit(): number | null {
    const raw = process.env[LIMIT_ENV];
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      this.logger.warn(
        `${LIMIT_ENV}="${raw}" is not a positive integer; treating the assistant as unlimited.`,
      );
      return null;
    }
    return parsed;
  }

  /**
   * Today's usage for this operator, or `undefined` when quotas are off.
   *
   * `undefined` rather than a zero row: the contract distinguishes "quota not
   * enforced for this business" (field absent) from "unlimited on this plan"
   * (`messagesLimit: null`), and only the first is true here.
   */
  async summary(
    restaurantId: string,
    userId: string,
  ): Promise<AgentUsageSummary | undefined> {
    const limit = this.limit();
    if (limit === null) return undefined;

    const row = await this.today(restaurantId, userId);
    return { messagesUsed: row?.messages ?? 0, messagesLimit: limit };
  }

  /**
   * Refuse the turn when the operator has spent today's allowance.
   *
   * Checked before the user's message is persisted: a question that was never
   * going to be answered should not be left sitting in the transcript looking
   * like the assistant ignored it.
   */
  async assertWithinQuota(restaurantId: string, userId: string): Promise<void> {
    const limit = this.limit();
    if (limit === null) return;

    const row = await this.today(restaurantId, userId);
    const used = row?.messages ?? 0;
    if (used < limit) return;

    throw new HttpException(
      {
        code: 'QUOTA_EXCEEDED',
        message: `You have used all ${limit} assistant messages for today. The allowance resets at midnight.`,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Add one message and its tokens to today's row.
   *
   * Never throws. This runs from the stream's `onFinish`, after the response
   * has already reached the operator, so a failure here has nowhere to surface
   * — and an accounting write is not worth an unhandled rejection.
   */
  async record(input: RecordUsageInput): Promise<void> {
    try {
      const date = await this.businessDate(input.restaurantId);
      await this.prisma.agentUsageDaily.upsert({
        where: {
          restaurantId_userId_date: {
            restaurantId: input.restaurantId,
            userId: input.userId,
            date,
          },
        },
        create: {
          restaurantId: input.restaurantId,
          userId: input.userId,
          date,
          messages: 1,
          promptTokens: input.promptTokens,
          completionTokens: input.completionTokens,
        },
        update: {
          messages: { increment: 1 },
          promptTokens: { increment: input.promptTokens },
          completionTokens: { increment: input.completionTokens },
        },
      });
    } catch (err) {
      this.logger.error(
        `Failed to record agent usage for business ${input.restaurantId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * Usage over a range of business-local days.
   *
   * Reads the `AgentUsageDaily` rollup rather than aggregating `AgentMessage`,
   * for the same reason the quota check does: the rollup is one row per
   * operator per day, and the alternative grows without bound.
   *
   * **`costMinor` is `0` on every row today.** No code path writes a non-zero
   * value: `AiModel` persists `isFree` and no prices, and converting a USD list
   * price into the business's currency would need an FX rate this platform
   * deliberately does not carry. The field is wired end to end and reports what
   * is stored, which is nothing — see the contract's §5 note. Tokens are real;
   * a UI should lead with those.
   */
  async range(
    restaurantId: string,
    userId: string,
    dto: UsageQueryDto,
    timezone: string,
  ): Promise<UsageReport> {
    const scope = dto.scope ?? 'me';
    const now = new Date();

    const to = dto.to ? dateOnly(dto.to) : formatDateOnlyInTz(now, timezone);
    const from = dto.from
      ? dateOnly(dto.from)
      : formatDateOnlyInTz(
          startOfDayOffsetInTz(now, -(DEFAULT_RANGE_DAYS - 1), timezone),
          timezone,
        );

    if (from > to) {
      throw new BadRequestException({
        code: 'INVALID_RANGE',
        message: 'The start of the range is after its end.',
      });
    }
    if (daysBetween(from, to) > MAX_RANGE_DAYS) {
      throw new BadRequestException({
        code: 'INVALID_RANGE',
        message: `A usage range covers at most ${MAX_RANGE_DAYS} days.`,
      });
    }

    const rows = await this.prisma.agentUsageDaily.findMany({
      where: {
        restaurantId,
        // `scope: 'business'` drops the user predicate — the controller has
        // already refused the roles that may not see it. Dropping it here
        // rather than in the controller keeps the authorisation decision and
        // the query that depends on it from drifting apart.
        ...(scope === 'business' ? {} : { userId }),
        // A DATE column, so the bounds are UTC-midnight keys of the business's
        // own calendar days — the same keys `record` writes. Comparing against
        // instants would shift the window by the offset.
        date: { gte: dateKey(from), lte: dateKey(to) },
      },
      orderBy: { date: 'asc' },
      select: {
        date: true,
        messages: true,
        promptTokens: true,
        completionTokens: true,
        costMinor: true,
        currency: true,
      },
    });

    // `scope: 'business'` returns one row per operator per day, so days are
    // folded rather than mapped. A Map keyed on the formatted date keeps the
    // ascending order the query already established.
    const byDay = new Map<string, UsageDay>();
    let currency: string | undefined;
    for (const row of rows) {
      // The stored value is UTC midnight of the business's calendar day, so
      // formatting it in UTC reads back exactly the day it was filed under.
      // Re-resolving it in the business timezone would shift it a day west.
      const key = row.date.toISOString().slice(0, 10);
      const day = byDay.get(key) ?? {
        date: key,
        messages: 0,
        tokens: 0,
        costMinor: 0,
      };
      day.messages += row.messages;
      day.tokens += row.promptTokens + row.completionTokens;
      day.costMinor += row.costMinor;
      byDay.set(key, day);
      currency ??= row.currency;
    }

    // Days with no activity are omitted rather than zero-filled: the client
    // owns its axis, and guessing the granularity it wants here would be wrong
    // for a sparkline and wrong again for a table.
    const daily = [...byDay.values()];
    const totals = daily.reduce(
      (acc, day) => ({
        messages: acc.messages + day.messages,
        tokens: acc.tokens + day.tokens,
        costMinor: acc.costMinor + day.costMinor,
      }),
      { messages: 0, tokens: 0, costMinor: 0 },
    );

    const limit = this.limit();
    return {
      scope,
      from,
      to,
      totals: { ...totals, currency: currency ?? 'INR' },
      daily,
      // Always about the caller, whatever the scope: the cap is per operator,
      // and a business-wide chart with somebody else's allowance on it would
      // be read as the business's own.
      ...(limit === null
        ? {}
        : {
            quota: {
              messagesLimit: limit,
              resetsAt: startOfDayOffsetInTz(now, 1, timezone).toISOString(),
            },
          }),
    };
  }

  private async today(restaurantId: string, userId: string) {
    const date = await this.businessDate(restaurantId);
    return this.prisma.agentUsageDaily.findUnique({
      where: {
        restaurantId_userId_date: { restaurantId, userId, date },
      },
      select: { messages: true },
    });
  }

  /**
   * The calendar day in the business's own timezone.
   *
   * A UTC day would reset an Indian outlet's allowance at 5:30am, mid-service
   * for a late-night kitchen and hours after the shift they were working when
   * they hit the cap.
   */
  private async businessDate(restaurantId: string): Promise<Date> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { timezone: true },
    });
    return dateOnlyKeyInTz(new Date(), restaurant?.timezone ?? 'UTC');
  }
}

/**
 * The `YYYY-MM-DD` part of a validated ISO-8601 value.
 *
 * The DTO accepts full timestamps as well as bare dates, and a range is about
 * calendar days — keeping the time would compare a timestamp against a DATE
 * column and quietly exclude the day it names.
 */
function dateOnly(iso: string): string {
  return iso.slice(0, 10);
}

/**
 * The value a `@db.Date` bound must be given.
 *
 * Prisma truncates the `Date` it is handed in UTC, so UTC midnight of the named
 * calendar day is the only value that compares as that day. This mirrors what
 * `dateOnlyKeyInTz` writes; a server-local midnight would be off by one on any
 * negative-offset host.
 */
function dateKey(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

/** Inclusive span in days between two `YYYY-MM-DD` values. */
function daysBetween(from: string, to: string): number {
  const ms = dateKey(to).getTime() - dateKey(from).getTime();
  return Math.round(ms / 86_400_000) + 1;
}
