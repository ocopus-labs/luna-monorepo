import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  dateOnlyKeyInTz,
  formatDateOnlyInTz,
  startOfDayOffsetInTz,
} from 'src/lib/common/utils/date.util';
import type { UsageQueryDto } from './dto';
import { allowanceTimezone } from './allowance-period';
import type { AgentQuota } from './agent-allowance.service';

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
    /** `scope=business` only: how many people used it, never who (§5). */
    activePeople?: number;
  };
  daily: UsageDay[];
  /** The allowance, trimmed to the caller's role (contract v1.8 §2). */
  quota?: AgentQuota;
}

@Injectable()
export class AgentUsageService {
  private readonly logger = new Logger(AgentUsageService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Add a turn's tokens to today's row. The message itself was counted when
   * it was reserved (`AgentAllowanceService.reserve`); an auto-title records
   * tokens with no message (BE-AI-05).
   *
   * Never throws. This runs from the stream's end, after the response has
   * already reached the operator, so a failure here has nowhere to surface.
   */
  async recordTokens(input: RecordUsageInput): Promise<void> {
    if (input.promptTokens <= 0 && input.completionTokens <= 0) return;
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
          messages: 0,
          promptTokens: input.promptTokens,
          completionTokens: input.completionTokens,
        },
        update: {
          promptTokens: { increment: input.promptTokens },
          completionTokens: { increment: input.completionTokens },
        },
      });
    } catch (err) {
      this.logger.error(
        `Failed to record agent usage for business ${input.restaurantId}: ` +
          (err instanceof Error ? err.name : 'error'),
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
        userId: true,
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
    const people = new Set<string>();
    let currency: string | undefined;
    for (const row of rows) {
      if (row.messages > 0) people.add(row.userId);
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

    return {
      scope,
      from,
      to,
      totals: {
        ...totals,
        currency: currency ?? 'INR',
        ...(scope === 'business' ? { activePeople: people.size } : {}),
      },
      daily,
    };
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
    // The allowance's zone (IST fallback), so tokens land on the same day
    // the reservation charged.
    return dateOnlyKeyInTz(new Date(), allowanceTimezone(restaurant?.timezone));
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
