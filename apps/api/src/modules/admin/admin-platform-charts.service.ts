import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  GATEWAY_BILLED_SOURCES,
  LIVE_STATUSES,
  PLATFORM_TIME_ZONE,
} from 'src/lib/billing';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import type { ReportingClient } from 'src/lib/reporting';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { PLATFORM_CURRENCY } from './admin-metrics.service';
import type {
  AdminDailyDto,
  AdminPlatformMixDto,
} from './dto/admin-platform-charts.dto';

/** At most a year and a day of daily rows per read (a calendar heatmap). */
export const DAILY_MAX_DAYS = 366;
/** The signup funnel's cohort: businesses created in the last 90 days (rolling). */
export const FUNNEL_DAYS = 90;

const DAY = 86_400_000;
const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);

/** A real `YYYY-MM-DD` day (round-trips through a UTC date). */
export function isCalendarDay(d: string): boolean {
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && dayKey(t) === d;
}

/** Every `YYYY-MM-DD` from `from` to `to`, inclusive. */
export function dayKeys(from: string, to: string): string[] {
  const out: string[] = [];
  for (
    let t = Date.parse(`${from}T00:00:00Z`);
    t <= Date.parse(`${to}T00:00:00Z`);
    t += DAY
  ) {
    out.push(dayKey(t));
  }
  return out;
}

/**
 * The IST day range a daily read covers: the last 30 days by default,
 * never past today, at most {@link DAILY_MAX_DAYS} days.
 */
export function dailyRange(
  from: string | undefined,
  to: string | undefined,
  now: Date,
): { from: string; to: string } {
  for (const d of [from, to]) {
    // The DTO checks the shape; a real calendar day is checked here
    // (2026-13-01 or 2026-02-30 is a 400, not a Postgres error).
    if (d !== undefined && !isCalendarDay(d)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: `${d} is not a calendar day.`,
      });
    }
  }
  const today = formatDateOnlyInTz(now, PLATFORM_TIME_ZONE);
  const end = to && to < today ? to : today;
  const start = from ?? dayKey(Date.parse(`${end}T00:00:00Z`) - 29 * DAY);
  if (start > end) {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: 'from must be on or before to.',
    });
  }
  // Counted from the instants, before any list of days is built.
  const span =
    (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY +
    1;
  if (span > DAILY_MAX_DAYS) {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: `A daily read covers at most ${DAILY_MAX_DAYS} days.`,
    });
  }
  return { from: start, to: end };
}

/**
 * Read-only figures behind the admin console's charts (UI-4g): counts per
 * IST day (platform audit entries, webhooks received and failed) and the
 * shape of the business base (by plan, by state, the signup funnel). Every
 * figure is a count over platform tables; no tenant data leaves its
 * business, and no person is named.
 */
@Injectable()
export class AdminPlatformChartsService {
  constructor(private readonly prisma: PrismaService) {}

  private get raw(): ReportingClient {
    return this.prisma;
  }

  /** Counts per IST day, every day present (zeros included). */
  async daily(
    q: { from?: string; to?: string },
    now = new Date(),
  ): Promise<AdminDailyDto> {
    const { from, to } = dailyRange(q.from, q.to, now);
    const tz = PLATFORM_TIME_ZONE;
    // The window as instants: IST midnight of `from` to IST midnight after `to`.
    const istDay = (col: string) =>
      Prisma.raw(`((${col} AT TIME ZONE 'UTC') AT TIME ZONE '${tz}')::date`);
    const start = Prisma.sql`((${from}::date)::timestamp AT TIME ZONE ${tz}) AT TIME ZONE 'UTC'`;
    const end = Prisma.sql`(((${to}::date + 1))::timestamp AT TIME ZONE ${tz}) AT TIME ZONE 'UTC'`;
    const [audit, hooks] = await Promise.all([
      this.raw.$queryRaw<Array<{ day: string; n: number }>>(Prisma.sql`
        SELECT to_char(${istDay('a.created_at')}, 'YYYY-MM-DD') AS day, COUNT(*)::int AS n
          FROM platform_audit_logs a
         WHERE a.created_at >= ${start} AND a.created_at < ${end}
         GROUP BY 1`),
      this.raw.$queryRaw<
        Array<{ day: string; n: number; failed: number }>
      >(Prisma.sql`
        SELECT to_char(${istDay('w.created_at')}, 'YYYY-MM-DD') AS day,
               COUNT(*)::int AS n,
               COUNT(*) FILTER (WHERE w.status IN ('failed', 'needs_attention'))::int AS failed
          FROM webhook_events w
         WHERE w.created_at >= ${start} AND w.created_at < ${end}
         GROUP BY 1`),
    ]);
    const auditBy = new Map(audit.map((r) => [r.day, Number(r.n)]));
    const hooksBy = new Map(hooks.map((r) => [r.day, r]));
    return {
      asOf: now,
      from,
      to,
      days: dayKeys(from, to).map((day) => ({
        day,
        auditEntries: auditBy.get(day) ?? 0,
        webhooksReceived: Number(hooksBy.get(day)?.n ?? 0),
        webhooksFailed: Number(hooksBy.get(day)?.failed ?? 0),
      })),
    };
  }

  /**
   * The business base (deleted ones left out): by live plan (none = Free),
   * by the state on the business's address as written (the console maps
   * codes and spellings to the Survey of India boundaries), and the funnel
   * of the last {@link FUNNEL_DAYS} days' new businesses: created, made a
   * first invoiced sale, and (of those) paying through the payment
   * provider: the overview's paying rule (`mrrOfRow`: gateway-billed, active
   * or past due, a recurring amount, in the platform currency). Each step is inside the one before, so the funnel narrows.
   */
  async mix(now = new Date()): Promise<AdminPlatformMixDto> {
    const live = Prisma.join([...LIVE_STATUSES]);
    const paid = Prisma.join([...GATEWAY_BILLED_SOURCES]);
    const since = new Date(now.getTime() - FUNNEL_DAYS * DAY);
    const [plans, states, funnel] = await Promise.all([
      this.raw.$queryRaw<
        Array<{ slug: string | null; name: string | null; n: number }>
      >(Prisma.sql`
        SELECT p.slug, p.display_name AS name, COUNT(*)::int AS n
          FROM businesses b
          LEFT JOIN subscriptions s ON s.business_id = b.id AND s.status IN (${live})
          LEFT JOIN subscription_plans p ON p.id = s.plan_id
         WHERE b.status <> 'deleted'
         GROUP BY 1, 2`),
      this.raw.$queryRaw<Array<{ state: string; n: number }>>(Prisma.sql`
        SELECT NULLIF(TRIM(b.address->>'state'), '') AS state, COUNT(*)::int AS n
          FROM businesses b
         WHERE b.status <> 'deleted'
         GROUP BY 1`),
      this.raw.$queryRaw<
        Array<{
          created: number;
          first_sale: number;
          paying: number;
        }>
      >(Prisma.sql`
        WITH cohort AS (
          SELECT b.id,
                 EXISTS (SELECT 1 FROM orders o
                          WHERE o.business_id = b.id AND o.invoiced_at IS NOT NULL) AS sold,
                 EXISTS (SELECT 1 FROM subscriptions s
                          WHERE s.business_id = b.id
                            AND s.status IN ('active', 'past_due')
                            AND s.source IN (${paid})
                            AND s.currency = ${PLATFORM_CURRENCY}
                            AND COALESCE(s.recurring_amount_paise, 0) > 0) AS paid
            FROM businesses b
           WHERE b.status <> 'deleted' AND b.created_at >= ${since})
        SELECT COUNT(*)::int AS created,
               COUNT(*) FILTER (WHERE sold)::int AS first_sale,
               COUNT(*) FILTER (WHERE sold AND paid)::int AS paying
          FROM cohort`),
    ]);

    const byPlan = new Map<
      string,
      { slug: string; name: string; businesses: number }
    >();
    for (const r of plans) {
      const slug = r.slug ?? 'free';
      const prev = byPlan.get(slug);
      byPlan.set(slug, {
        slug,
        name: r.name ?? prev?.name ?? 'Free',
        businesses: (prev?.businesses ?? 0) + Number(r.n),
      });
    }
    const f = funnel[0];
    return {
      asOf: now,
      byPlan: [...byPlan.values()].sort(
        (a, b) => b.businesses - a.businesses || a.name.localeCompare(b.name),
      ),
      byState: states
        .map((r) => ({ state: r.state, businesses: Number(r.n) }))
        .sort(
          (a, b) =>
            b.businesses - a.businesses ||
            (a.state ?? '').localeCompare(b.state ?? ''),
        ),
      funnel: {
        days: FUNNEL_DAYS,
        created: Number(f?.created ?? 0),
        firstSale: Number(f?.first_sale ?? 0),
        paying: Number(f?.paying ?? 0),
      },
    };
  }
}
