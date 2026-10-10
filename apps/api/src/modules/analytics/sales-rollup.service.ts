import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { CronLock } from 'src/lib/locks';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { recomputeSalesDay, type RecomputeResult } from 'src/lib/reporting';
import { PrismaService } from 'src/modules/prisma/prisma.service';

/** A day is recomputed once its events have been quiet this long (debounce). */
export const ROLLUP_QUIET_MS = 30_000;
/** …or once its oldest event has waited this long (a rush never starves it). */
export const ROLLUP_MAX_WAIT_MS = 5 * 60_000;
/** Days recomputed per tick. */
const BATCH = 50;
/** Candidate days read per tick (today's are skipped in code). */
const CANDIDATES = 200;
/** Event ids deleted per recompute; a day with more stays due for the next tick. */
const MAX_IDS = 5000;
/** A failing day waits 1, 2, 4 … minutes (at most an hour) before its next try. */
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;
/** The nightly repair runs in this business-clock hour (§9). */
export const REPAIR_HOUR = 4;

interface DueDay {
  restaurant_id: string;
  day: string;
  ids: string[];
  timezone: string | null;
}

const shiftKey = (key: string, days: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** The hour (0–23) of `now` on a business's wall clock. */
export function localHour(now: Date, timeZone: string): number {
  const h = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  return Number(h) % 24;
}

/**
 * Keeps the `sales_daily` rollup right (analytics-brief §9, BE-ANA-10).
 *
 * - **Processor** (every 15 s): closed business days (before today on the
 *   business clock) with pending `sales_daily_events` that have been quiet
 *   for 30 s (or waited 5 min) are recomputed whole, oldest day first, in
 *   one transaction that also deletes exactly the events it saw. An event
 *   committed meanwhile survives and triggers the next recompute, so a
 *   figure is never silently stale. Today is skipped until it closes (it is
 *   always read live); a day that fails backs off (1 min doubling to 1 h)
 *   so it never starves the queue.
 * - **Nightly repair** (hourly, for businesses whose clock reads 04:xx):
 *   yesterday and the day before are recomputed whatever the events say,
 *   covering a marker that was skipped (savepoint rollback) or a write path
 *   that has no marker.
 *
 * Both run under `@CronLock`, so one instance works at a time. A failed
 * recompute leaves its events in place and is retried on the next tick; it
 * never touches an order or a payment.
 */
@Injectable()
export class SalesRollupService {
  private readonly logger = new Logger(SalesRollupService.name);
  /** `restaurant|day` → retry not before (per instance; a failure never starves the queue). */
  private readonly backoff = new Map<
    string,
    { failures: number; until: number }
  >();

  constructor(private readonly prisma: PrismaService) {}

  @Cron('*/15 * * * * *')
  @CronLock('analytics:sales-rollup', { ttlMs: 120_000 })
  async processDue(now: Date = new Date()): Promise<number> {
    let due: DueDay[];
    try {
      due = await this.prisma.$queryRaw<DueDay[]>(Prisma.sql`
        SELECT e.restaurant_id,
               to_char(e.business_day, 'YYYY-MM-DD') AS day,
               (array_agg(e.id::text ORDER BY e.id))[1:${MAX_IDS}] AS ids,
               MAX(r.timezone) AS timezone
        FROM sales_daily_events e
        JOIN restaurants r ON r.id = e.restaurant_id
        GROUP BY e.restaurant_id, e.business_day
        HAVING MAX(e.created_at) < ${new Date(now.getTime() - ROLLUP_QUIET_MS)}
            OR MIN(e.created_at) < ${new Date(now.getTime() - ROLLUP_MAX_WAIT_MS)}
        ORDER BY e.business_day ASC, MIN(e.created_at) ASC
        LIMIT ${CANDIDATES}`);
    } catch (err) {
      // Not migrated yet: nothing to do (reports read live).
      this.logger.debug(`rollup poll skipped: ${String(err).slice(0, 200)}`);
      return 0;
    }
    let done = 0;
    let tried = 0;
    for (const d of due) {
      if (tried >= BATCH) break;
      const tz = d.timezone && isValidTimeZone(d.timezone) ? d.timezone : 'UTC';
      // Today is never read from the rollup: it is computed once it closes
      // (its events wait), so a busy till isn't recomputed every 30 s.
      if (d.day >= formatDateOnlyInTz(now, tz)) continue;
      const key = `${d.restaurant_id}|${d.day}`;
      const wait = this.backoff.get(key);
      if (wait && wait.until > now.getTime()) continue;
      tried += 1;
      const ok = await this.recompute(d.restaurant_id, d.day, tz, d.ids);
      if (ok) {
        this.backoff.delete(key);
        done += 1;
      } else {
        const failures = (wait?.failures ?? 0) + 1;
        this.backoff.set(key, {
          failures,
          until:
            now.getTime() +
            Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (failures - 1)),
        });
      }
    }
    return done;
  }

  @Cron('0 5 * * * *')
  @CronLock('analytics:sales-rollup-repair', { ttlMs: 50 * 60_000 })
  async nightlyRepair(now: Date = new Date()): Promise<number> {
    const businesses = await this.prisma.restaurant.findMany({
      where: { status: { not: 'deleted' } },
      select: { id: true, timezone: true },
    });
    let done = 0;
    for (const b of businesses) {
      const tz = isValidTimeZone(b.timezone) ? b.timezone : 'UTC';
      if (localHour(now, tz) !== REPAIR_HOUR) continue;
      const today = formatDateOnlyInTz(now, tz);
      for (const day of [shiftKey(today, -1), shiftKey(today, -2)]) {
        if (await this.recompute(b.id, day, tz, [])) done += 1;
      }
    }
    if (done) this.logger.log(`nightly repair recomputed ${done} day(s)`);
    return done;
  }

  /**
   * Recompute one business day and drop the events seen before it started.
   * Returns false (and leaves the events for the next tick) on failure.
   */
  async recompute(
    restaurantId: string,
    day: string,
    timeZone: string | null,
    eventIds: readonly string[],
  ): Promise<RecomputeResult | null> {
    const tz = timeZone && isValidTimeZone(timeZone) ? timeZone : 'UTC';
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const result = await recomputeSalesDay(tx, restaurantId, day, tz);
          if (eventIds.length) {
            await tx.$executeRaw(Prisma.sql`
              DELETE FROM sales_daily_events
              WHERE restaurant_id = ${restaurantId}
                AND id IN (${Prisma.join(eventIds.map((id) => Prisma.sql`${id}::bigint`))})`);
          }
          return result;
        },
        { maxWait: 10_000, timeout: 120_000 },
      );
    } catch (err) {
      this.logger.warn(
        `rollup recompute failed for ${restaurantId} ${day}: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown'}`,
      );
      return null;
    }
  }
}
