import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  PLATFORM_TIME_ZONE,
  arpbPaise,
  churnBetween,
  isMonthKey,
  istMonthKey,
  istMonthWindow,
  monthKeys,
  monthlyPaise,
  movementBetween,
  mrrAt,
  mrrOfRow,
  replayLedger,
  shiftMonthKey,
  trialConversion,
  writePlatformAudit,
  type Movement,
  type ReplayedEvent,
  type TrialConversion,
  GATEWAY_BILLED_WHERE,
  isGatewayBilled,
} from 'src/lib/billing';
import {
  dayRangeInTz,
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import {
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import {
  compareRange,
  invoiceWindowSql,
  salesFiguresBy,
  type ReportingClient,
  type SalesFigures,
} from 'src/lib/reporting';
import {
  column,
  istDateRange,
  nullsLast,
  offsetPage,
  searchText,
  snapshotAt,
  sortOrderBy,
} from 'src/lib/admin-list';
import { BillingReconcileService } from 'src/modules/subscription';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  looksLikeContactDetails,
  redactFreeText,
} from 'src/lib/common/utils/pii-mask';
import type {
  AdminAnalyticsDto,
  AdminHealthDto,
  AdminLiveStatsDto,
  BillingDriftListDto,
  BillingDriftQueryDto,
  BillingDriftRowDto,
  BillingReconcileResultDto,
  CollectedBucketDto,
  InstantWindowDto,
  MetricsChurnDto,
  MetricsCollectedDto,
  MetricsMrrDto,
  MetricsOverviewDto,
  MetricsTenantSalesDto,
  MrrMovementDto,
  TenantSalesBucketDto,
  TenantSalesBusinessDto,
  TenantSalesSeriesDto,
} from './dto/admin-metrics.dto';

/** The platform billing bucket at launch (§7 "Common rules"). */
export const PLATFORM_CURRENCY = 'INR';
/** At most two years of months in one MRR series. */
export const MRR_SERIES_MAX_MONTHS = 24;
const TOP_BUSINESSES = 10;
const SCOPE_CHUNK = 500;
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export interface AdminActor {
  adminId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const movementDto = (m: Movement): MrrMovementDto => ({
  newPaise: m.new,
  expansionPaise: m.expansion,
  contractionPaise: m.contraction,
  churnPaise: m.churn,
  reactivationPaise: m.reactivation,
  transfersPaise: m.transfers,
  netNewPaise: m.netNew,
});

const windowDto = (
  r: FinanceRange | (InstantWindowDto & { from: string; to: string }),
): InstantWindowDto => ({
  from: r.from,
  to: r.to,
  start: r.start,
  end: r.end,
});

function chunks<T>(xs: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Per-business M1 rows, the input of every tenant-sales figure (P11). */
export interface BusinessSales {
  businessId: string;
  businessName: string;
  businessType: string;
  currency: string;
  figures: SalesFigures;
}

/**
 * Per-currency buckets from per-business M1 figures: a bucket is exactly
 * the sum of its businesses (P11 parity, `admin-metrics.service.spec.ts`).
 * Each business's figure is already rounded to the paisa by the reporting
 * library; sums are Decimal, so nothing is lost on the way.
 */
export function tenantSalesBuckets(
  rows: readonly BusinessSales[],
): TenantSalesBucketDto[] {
  const acc = new Map<
    string,
    {
      net: Prisma.Decimal;
      gross: Prisma.Decimal;
      refunds: Prisma.Decimal;
      bills: number;
      businesses: number;
    }
  >();
  for (const r of rows) {
    const f = r.figures;
    if (f.bills === 0 && f.creditNotes === 0) continue;
    const a = acc.get(r.currency) ?? {
      net: D(0),
      gross: D(0),
      refunds: D(0),
      bills: 0,
      businesses: 0,
    };
    a.net = a.net.plus(D(f.netSales));
    a.gross = a.gross.plus(D(f.grossSales));
    a.refunds = a.refunds.plus(D(f.refunds));
    a.bills += f.bills;
    a.businesses += 1;
    acc.set(r.currency, a);
  }
  return (
    [...acc.entries()]
      // INR first (the launch bucket), then the rest by code.
      .sort(([a], [b]) =>
        a === PLATFORM_CURRENCY
          ? -1
          : b === PLATFORM_CURRENCY
            ? 1
            : a.localeCompare(b),
      )
      .map(([currency, a]) => ({
        currency,
        netSales: a.net.toFixed(2),
        grossSales: a.gross.toFixed(2),
        refunds: a.refunds.toFixed(2),
        bills: a.bills,
        businesses: a.businesses,
      }))
  );
}

/** Top businesses by net sales, ranked within each currency, never across. */
export function topBusinessesByCurrency(
  rows: readonly BusinessSales[],
  limit = TOP_BUSINESSES,
): Array<{ currency: string; businesses: TenantSalesBusinessDto[] }> {
  const by = new Map<string, BusinessSales[]>();
  for (const r of rows) {
    if (r.figures.bills === 0 && r.figures.creditNotes === 0) continue;
    by.set(r.currency, [...(by.get(r.currency) ?? []), r]);
  }
  return [...by.entries()]
    .sort(([a], [b]) =>
      a === PLATFORM_CURRENCY
        ? -1
        : b === PLATFORM_CURRENCY
          ? 1
          : a.localeCompare(b),
    )
    .map(([currency, list]) => ({
      currency,
      businesses: list
        .sort(
          (x, y) =>
            y.figures.netSales - x.figures.netSales ||
            x.businessName.localeCompare(y.businessName),
        )
        .slice(0, limit)
        .map((r) => ({
          businessId: r.businessId,
          businessName: r.businessName,
          businessType: r.businessType,
          currency: r.currency,
          netSales: D(r.figures.netSales).toFixed(2),
          bills: r.figures.bills,
        })),
    }));
}

/**
 * Platform metrics (platform-admin brief §7, §12.2): MRR and its movement
 * from the `subscription_mrr_events` ledger, cash from
 * `subscription_payments`/`subscription_refunds`, tenant sales from the
 * reporting library. Read-only, except the drift acknowledgement and the
 * manual reconcile run, which write a platform audit row.
 */
@Injectable()
export class AdminMetricsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reconcile: BillingReconcileService,
  ) {}

  private get raw(): ReportingClient {
    return this.prisma;
  }

  // ── Ledger ─────────────────────────────────────────────────────────────

  /** The ledger of one currency, events strictly before `before`, replayed. */
  async ledger(
    before: Date,
    currency = PLATFORM_CURRENCY,
  ): Promise<ReplayedEvent[]> {
    const rows = await this.prisma.subscriptionMrrEvent.findMany({
      where: { currency, occurredAt: { lt: before } },
      select: {
        id: true,
        restaurantId: true,
        subscriptionId: true,
        mrrAfterPaise: true,
        occurredAt: true,
        createdAt: true,
        cause: true,
      },
      orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }],
    });
    return replayLedger(rows);
  }

  private async ledgerMeta(currency = PLATFORM_CURRENCY) {
    const [first, others] = await Promise.all([
      this.prisma.subscriptionMrrEvent.findFirst({
        where: { currency },
        orderBy: { occurredAt: 'asc' },
        select: { occurredAt: true },
      }),
      this.prisma.subscriptionMrrEvent.groupBy({
        by: ['currency'],
        where: { currency: { not: currency } },
      }),
    ]);
    return {
      ledgerStartsAt: first?.occurredAt ?? null,
      otherCurrencies: others.map((o) => o.currency).sort(),
    };
  }

  private parseAt(at: string | undefined, now: Date): Date {
    if (!at) return now;
    const t = new Date(at);
    if (Number.isNaN(t.getTime())) {
      throw new BadRequestException({
        code: 'METRICS_AT_INVALID',
        message: 'at must be an ISO date-time.',
      });
    }
    return t > now ? now : t;
  }

  // ── P10 ────────────────────────────────────────────────────────────────

  /** P10: active businesses with ≥ 1 invoice (reporting invoice rule) in the 30 days to `t`. */
  async activeBusinesses(t: Date): Promise<number> {
    const active = await this.prisma.restaurant.findMany({
      where: { status: 'active' },
      select: { id: true },
    });
    const w = { start: new Date(t.getTime() - 30 * 86_400_000), end: t };
    let n = 0;
    for (const ids of chunks(
      active.map((r) => r.id),
      SCOPE_CHUNK,
    )) {
      const rows = await this.raw.$queryRaw<Array<{ n: number }>>(Prisma.sql`
        SELECT COUNT(DISTINCT o.restaurant_id)::int AS n
          FROM orders o
         WHERE ${invoiceWindowSql(ids, w)}`);
      n += Number(rows[0]?.n ?? 0);
    }
    return n;
  }

  // ── Overview ───────────────────────────────────────────────────────────

  async overview(atIn?: string, now = new Date()): Promise<MetricsOverviewDto> {
    const at = this.parseAt(atIn, now);
    const edge = new Date(at.getTime() + 1);
    const [replayed, meta, trials, activeBusinesses, live, webhooks, drifts] =
      await Promise.all([
        this.ledger(edge),
        this.ledgerMeta(),
        this.prisma.subscription.count({
          where: {
            trialEnd: { gt: at },
            OR: [{ trialStart: null }, { trialStart: { lte: at } }],
            createdAt: { lte: at },
            AND: [{ OR: [{ endedAt: null }, { endedAt: { gt: at } }] }],
            source: 'trial',
          },
        }),
        this.activeBusinesses(at),
        this.prisma.subscription.findMany({
          where: {
            status: { in: ['past_due', 'on_hold'] },
            currency: PLATFORM_CURRENCY,
          },
          select: {
            status: true,
            source: true,
            recurringAmountPaise: true,
            billingInterval: true,
          },
        }),
        this.prisma.webhookEvent.count({
          where: { status: { in: ['needs_attention', 'failed'] } },
        }),
        this.prisma.billingDrift.count({ where: { resolvedAt: null } }),
      ]);
    const { mrrPaise, payingBusinesses } = mrrAt(replayed, edge);
    const pastDue = live.filter((r) => r.status === 'past_due');
    const onHold = live.filter((r) => r.status === 'on_hold');
    return {
      asOf: at,
      currency: PLATFORM_CURRENCY,
      mrrPaise,
      payingBusinesses,
      arpbPaise: arpbPaise(mrrPaise, payingBusinesses),
      activeTrials: trials,
      activeBusinesses,
      pastDue: pastDue.length,
      pastDueMrrPaise: pastDue.reduce((s, r) => s + mrrOfRow(r), 0),
      onHold: onHold.length,
      onHoldRecurringPaise: onHold
        .filter((r) => isGatewayBilled(r))
        .reduce(
          (s, r) => s + monthlyPaise(r.recurringAmountPaise, r.billingInterval),
          0,
        ),
      webhooksNeedingAttention: webhooks,
      openBillingDrifts: drifts,
      currentAsOf: now,
      ...meta,
    };
  }

  // ── MRR series (P1 + P2) ───────────────────────────────────────────────

  async mrr(
    q: { from?: string; to?: string },
    now = new Date(),
  ): Promise<MetricsMrrDto> {
    const thisMonth = istMonthKey(now);
    const to = q.to ?? thisMonth;
    const from = q.from ?? shiftMonthKey(to, -11);
    if (!isMonthKey(from) || !isMonthKey(to) || from > to) {
      throw new BadRequestException({
        code: 'FINANCE_RANGE_INVALID',
        message: 'Send from and to as YYYY-MM months, from on or before to.',
      });
    }
    const keys = monthKeys(from, to > thisMonth ? thisMonth : to);
    if (keys.length > MRR_SERIES_MAX_MONTHS) {
      throw new BadRequestException({
        code: 'FINANCE_RANGE_INVALID',
        message: `A series can cover at most ${MRR_SERIES_MAX_MONTHS} months. Narrow it.`,
      });
    }
    const edgeNow = new Date(now.getTime() + 1);
    const lastEnd = keys.length
      ? istMonthWindow(keys[keys.length - 1]).end
      : edgeNow;
    const [replayed, meta] = await Promise.all([
      this.ledger(lastEnd < edgeNow ? lastEnd : edgeNow),
      this.ledgerMeta(),
    ]);
    const months = keys.map((month) => {
      const w = istMonthWindow(month);
      const partial = w.end > now;
      const end = partial ? edgeNow : w.end;
      const s = mrrAt(replayed, w.start);
      const e = mrrAt(replayed, end);
      return {
        month,
        start: w.start,
        end: w.end,
        partial,
        mrrStartPaise: s.mrrPaise,
        mrrEndPaise: e.mrrPaise,
        payingStart: s.payingBusinesses,
        payingEnd: e.payingBusinesses,
        movement: movementDto(movementBetween(replayed, w.start, end)),
      };
    });
    return {
      asOf: now,
      currency: PLATFORM_CURRENCY,
      from,
      to,
      months,
      ledgerStartsAt: meta.ledgerStartsAt,
    };
  }

  // ── Churn (P4–P6) ──────────────────────────────────────────────────────

  async churn(
    q: { month?: string },
    now = new Date(),
  ): Promise<MetricsChurnDto> {
    const month = q.month ?? istMonthKey(now);
    if (!isMonthKey(month) || month > istMonthKey(now)) {
      throw new BadRequestException({
        code: 'FINANCE_RANGE_INVALID',
        message: 'Send month as YYYY-MM, this month or earlier.',
      });
    }
    const w = istMonthWindow(month);
    const partial = w.end > now;
    const end = partial ? new Date(now.getTime() + 1) : w.end;
    const replayed = await this.ledger(end);
    const c = churnBetween(replayed, w.start, end);

    const ids = c.churned
      .map((x) => x.business)
      .filter((b) => !b.startsWith('sub:') && !b.startsWith('event:'));
    // An empty `in` matches nothing, so no special case for "nobody churned".
    const [businesses, lastRows] = await Promise.all([
      this.prisma.restaurant.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true },
      }),
      this.prisma.subscription.findMany({
        where: { restaurantId: { in: ids }, source: GATEWAY_BILLED_WHERE },
        orderBy: { createdAt: 'desc' },
        select: {
          restaurantId: true,
          plan: { select: { displayName: true } },
        },
      }),
    ]);
    const nameOf = new Map(businesses.map((b) => [b.id, b.name]));
    const planOf = new Map<string, string>();
    for (const r of lastRows)
      if (!planOf.has(r.restaurantId))
        planOf.set(r.restaurantId, r.plan.displayName);
    const endPaying = mrrAt(replayed, end);
    return {
      asOf: now,
      currency: PLATFORM_CURRENCY,
      month,
      start: w.start,
      end: w.end,
      partial,
      payingAtStart: c.payingAtStart,
      payingAtEnd: c.payingAtEnd,
      mrrStartPaise: c.mrrStartPaise,
      mrrEndPaise: c.mrrEndPaise,
      movement: movementDto(c.movement),
      startCohortLossPaise: c.startCohortLossPaise,
      logoChurnRate: c.logoChurnRate,
      grossMrrChurnRate: c.grossMrrChurnRate,
      netMrrRetention: c.netMrrRetention,
      arpbPaise: arpbPaise(endPaying.mrrPaise, endPaying.payingBusinesses),
      churned: c.churned.map((x) => {
        const id =
          x.business.startsWith('sub:') || x.business.startsWith('event:')
            ? null
            : x.business;
        return {
          businessId: id,
          businessName: id ? (nameOf.get(id) ?? null) : null,
          planName: id ? (planOf.get(id) ?? null) : null,
          mrrStartPaise: x.mrrStartPaise,
          churnedAt: x.churnedAt,
        };
      }),
    };
  }

  /** P8 trial conversion for trials ending in an IST range. */
  async trialConversion(
    range: FinanceRange,
    now = new Date(),
  ): Promise<TrialConversion> {
    const trials = await this.prisma.subscription.findMany({
      where: { source: 'trial', trialEnd: { gte: range.start, lt: range.end } },
      select: { restaurantId: true, trialStart: true, trialEnd: true },
    });
    const replayed = await this.ledger(new Date(now.getTime() + 1));
    return trialConversion(
      trials.map((t) => ({
        restaurantId: t.restaurantId,
        trialStart: t.trialStart,
        trialEnd: t.trialEnd ?? range.start,
      })),
      replayed,
      now,
    );
  }

  // ── Collected (P9) ─────────────────────────────────────────────────────

  private istRange(
    from: string | undefined,
    to: string | undefined,
    now: Date,
  ): FinanceRange {
    if (!from && !to) {
      const month = istMonthWindow(istMonthKey(now));
      const today = formatDateOnlyInTz(now, PLATFORM_TIME_ZONE);
      return parseFinanceRange(
        formatDateOnlyInTz(month.start, PLATFORM_TIME_ZONE),
        today,
        PLATFORM_TIME_ZONE,
      );
    }
    return parseFinanceRange(from, to, PLATFORM_TIME_ZONE);
  }

  async collectedIn(w: {
    start: Date;
    end: Date;
  }): Promise<CollectedBucketDto[]> {
    const [paid, refunds] = await Promise.all([
      this.prisma.subscriptionPayment.groupBy({
        by: ['currency'],
        where: { status: 'succeeded', paidAt: { gte: w.start, lt: w.end } },
        _sum: { amountPaise: true, taxPaise: true },
        _count: { _all: true },
      }),
      // Each refund is capped at what is left of its payment (a duplicate or
      // over-sized refund event can't overstate it), and its ex-GST share is
      // the difference of cumulative rounded shares, so a payment refunded in
      // parts nets to exactly its ex-GST amount.
      this.raw.$queryRaw<
        Array<{
          currency: string;
          n: number;
          refunded: bigint | number | null;
          refunded_ex: bigint | number | string | null;
        }>
      >(Prisma.sql`
        WITH touched AS (
          SELECT DISTINCT dodo_payment_id FROM subscription_refunds
           WHERE refunded_at >= ${w.start} AND refunded_at < ${w.end}
        ), r AS (
          SELECT rf.id, rf.currency, rf.refunded_at, rf.amount_paise,
                 p.amount_paise AS pay, p.tax_paise AS tax,
                 COALESCE(SUM(rf.amount_paise) OVER (
                   PARTITION BY rf.dodo_payment_id ORDER BY rf.refunded_at, rf.id
                   ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS prior
            FROM subscription_refunds rf
            JOIN touched t ON t.dodo_payment_id = rf.dodo_payment_id
            LEFT JOIN subscription_payments p ON p.id = rf.payment_id
        ), c AS (
          SELECT currency, refunded_at, pay, tax,
                 CASE WHEN pay IS NULL THEN 0 ELSE LEAST(prior, pay) END AS b,
                 CASE WHEN pay IS NULL THEN amount_paise
                      ELSE GREATEST(0, LEAST(amount_paise, pay - LEAST(prior, pay))) END AS capped
            FROM r
        )
        SELECT currency,
               COUNT(*)::int AS n,
               SUM(capped)::bigint AS refunded,
               SUM(CASE WHEN pay > 0
                        THEN ROUND((b + capped)::numeric * (pay - tax) / pay)
                             - ROUND(b::numeric * (pay - tax) / pay)
                        ELSE capped END)::bigint AS refunded_ex
          FROM c
         WHERE refunded_at >= ${w.start} AND refunded_at < ${w.end}
         GROUP BY currency`),
    ]);
    const currencies = [
      ...new Set([
        ...paid.map((p) => p.currency),
        ...refunds.map((r) => r.currency),
      ]),
    ].sort((a, b) =>
      a === PLATFORM_CURRENCY
        ? -1
        : b === PLATFORM_CURRENCY
          ? 1
          : a.localeCompare(b),
    );
    return currencies.map((currency) => {
      const p = paid.find((x) => x.currency === currency);
      const r = refunds.find((x) => x.currency === currency);
      const paidPaise = p?._sum.amountPaise ?? 0;
      const paidExGstPaise = paidPaise - (p?._sum.taxPaise ?? 0);
      const refundedPaise = Number(r?.refunded ?? 0);
      const refundedExGstPaise = Number(r?.refunded_ex ?? 0);
      return {
        currency,
        payments: p?._count._all ?? 0,
        paidPaise,
        paidExGstPaise,
        refunds: Number(r?.n ?? 0),
        refundedPaise,
        refundedExGstPaise,
        netPaise: paidPaise - refundedPaise,
        netExGstPaise: paidExGstPaise - refundedExGstPaise,
      };
    });
  }

  async collected(
    q: { from?: string; to?: string },
    now = new Date(),
  ): Promise<MetricsCollectedDto> {
    const range = this.istRange(q.from, q.to, now);
    const cmp = compareRange(range, now);
    const [buckets, previousBuckets] = await Promise.all([
      this.collectedIn(cmp.current),
      this.collectedIn(cmp.previous),
    ]);
    return {
      asOf: now,
      range: windowDto(range),
      previous: windowDto(cmp.previous),
      buckets,
      previousBuckets,
    };
  }

  // ── Tenant sales (P11) ─────────────────────────────────────────────────

  /**
   * Per-business M1 over the inclusive keys `from..to`, each business on
   * its own day boundaries and in its own currency (D5): businesses are
   * grouped by (zone, currency) and each group is one `salesFiguresBy`
   * call per chunk, keyed by business.
   */
  async businessSales(from: string, to: string): Promise<BusinessSales[]> {
    const businesses = await this.prisma.restaurant.findMany({
      select: {
        id: true,
        name: true,
        type: true,
        currency: true,
        timezone: true,
      },
    });
    const groups = new Map<string, typeof businesses>();
    for (const b of businesses) {
      const tz = isValidTimeZone(b.timezone) ? b.timezone : PLATFORM_TIME_ZONE;
      const key = `${tz}|${b.currency}`;
      groups.set(key, [...(groups.get(key) ?? []), b]);
    }
    const out: BusinessSales[] = [];
    for (const [key, list] of groups) {
      const [tz, currency] = key.split('|');
      const window = parseFinanceRange(from, to, tz);
      for (const part of chunks(list, SCOPE_CHUNK)) {
        const figures = await salesFiguresBy(
          this.raw,
          { scope: part.map((b) => b.id), currency, window },
          { by: 'restaurant' },
        );
        for (const b of part) {
          const f = figures.get(b.id);
          if (!f) continue;
          out.push({
            businessId: b.id,
            businessName: b.name,
            businessType: b.type,
            currency,
            figures: f,
          });
        }
      }
    }
    return out;
  }

  /** Tenant net sales per business day per currency (each business's own day). */
  async salesSeries(from: string, to: string): Promise<TenantSalesSeriesDto[]> {
    const businesses = await this.prisma.restaurant.findMany({
      select: { id: true, currency: true, timezone: true },
    });
    const groups = new Map<string, string[]>();
    for (const b of businesses) {
      const tz = isValidTimeZone(b.timezone) ? b.timezone : PLATFORM_TIME_ZONE;
      const key = `${tz}|${b.currency}`;
      groups.set(key, [...(groups.get(key) ?? []), b.id]);
    }
    const acc = new Map<string, Map<string, Prisma.Decimal>>();
    for (const [key, ids] of groups) {
      const [tz, currency] = key.split('|');
      const window = parseFinanceRange(from, to, tz);
      for (const part of chunks(ids, SCOPE_CHUNK)) {
        const byDay = await salesFiguresBy(
          this.raw,
          { scope: part, currency, window },
          { by: 'day', timeZone: tz },
        );
        const days = acc.get(currency) ?? new Map<string, Prisma.Decimal>();
        for (const [day, f] of byDay)
          days.set(day, (days.get(day) ?? D(0)).plus(D(f.netSales)));
        acc.set(currency, days);
      }
    }
    const keys: string[] = [];
    for (
      let t = Date.parse(`${from}T00:00:00Z`);
      t <= Date.parse(`${to}T00:00:00Z`);
      t += 86_400_000
    ) {
      keys.push(new Date(t).toISOString().slice(0, 10));
    }
    return [...acc.entries()]
      .filter(([, days]) => [...days.values()].some((v) => !v.isZero()))
      .sort(([a], [b]) =>
        a === PLATFORM_CURRENCY
          ? -1
          : b === PLATFORM_CURRENCY
            ? 1
            : a.localeCompare(b),
      )
      .map(([currency, days]) => ({
        currency,
        days: keys.map((date) => ({
          date,
          netSales: (days.get(date) ?? D(0)).toFixed(2),
        })),
      }));
  }

  async tenantSales(
    q: { from?: string; to?: string },
    now = new Date(),
  ): Promise<MetricsTenantSalesDto> {
    const range = this.istRange(q.from, q.to, now);
    const cmp = compareRange(range, now);
    const [current, previous] = await Promise.all([
      this.businessSales(range.from, range.to),
      this.businessSales(cmp.previous.from, cmp.previous.to),
    ]);
    return {
      asOf: now,
      range: windowDto(range),
      previous: windowDto(cmp.previous),
      buckets: tenantSalesBuckets(current),
      previousBuckets: tenantSalesBuckets(previous),
      top: topBusinessesByCurrency(current),
    };
  }

  /** pa11: tenant sales (P11) with the previous range, growth counts and the daily series. */
  async analytics(
    q: { from?: string; to?: string },
    now = new Date(),
  ): Promise<AdminAnalyticsDto> {
    const sales = await this.tenantSales(q, now);
    const r = sales.range;
    const p = sales.previous;
    const [series, usersNow, usersPrev, bizNow, bizPrev] = await Promise.all([
      this.salesSeries(r.from, r.to),
      this.prisma.user.count({
        where: { createdAt: { gte: r.start, lt: r.end } },
      }),
      this.prisma.user.count({
        where: { createdAt: { gte: p.start, lt: p.end } },
      }),
      this.prisma.restaurant.count({
        where: { createdAt: { gte: r.start, lt: r.end } },
      }),
      this.prisma.restaurant.count({
        where: { createdAt: { gte: p.start, lt: p.end } },
      }),
    ]);
    return {
      ...sales,
      newUsers: { current: usersNow, previous: usersPrev },
      newBusinesses: { current: bizNow, previous: bizPrev },
      series,
    };
  }

  // ── Monitoring (pa12) ──────────────────────────────────────────────────

  async liveStats(now = new Date()): Promise<AdminLiveStatsDto> {
    const day = dayRangeInTz(now, PLATFORM_TIME_ZONE);
    const today = formatDateOnlyInTz(now, PLATFORM_TIME_ZONE);
    // The current IST hour and the 23 before it.
    const hourStart = (t: Date) => {
      const local = new Date(t.getTime() + 330 * 60_000);
      local.setUTCMinutes(0, 0, 0);
      return new Date(local.getTime() - 330 * 60_000);
    };
    const first = new Date(hourStart(now).getTime() - 23 * 3_600_000);
    const since24 = new Date(now.getTime() - 86_400_000);
    const [orders, hours, sales, newUsers, newBusinesses, hooks, errors] =
      await Promise.all([
        this.raw.$queryRaw<
          Array<{ placed: number; cancelled: number; businesses: number }>
        >(Prisma.sql`
        SELECT COUNT(*) FILTER (WHERE o.status <> 'cancelled')::int AS placed,
               COUNT(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled,
               COUNT(DISTINCT o.restaurant_id) FILTER (WHERE o.status <> 'cancelled')::int AS businesses
          FROM orders o
         WHERE o.deleted_at IS NULL AND o.created_at >= ${day.start} AND o.created_at < ${day.end}`),
        this.raw.$queryRaw<Array<{ h: string; n: number }>>(Prisma.sql`
        SELECT to_char(date_trunc('hour', o.created_at AT TIME ZONE 'UTC' AT TIME ZONE ${PLATFORM_TIME_ZONE}), 'YYYY-MM-DD"T"HH24') AS h,
               COUNT(*)::int AS n
          FROM orders o
         WHERE o.deleted_at IS NULL AND o.status <> 'cancelled' AND o.created_at >= ${first}
         GROUP BY 1`),
        this.businessSales(today, today),
        this.prisma.user.count({
          where: { createdAt: { gte: day.start, lt: day.end } },
        }),
        this.prisma.restaurant.count({
          where: { createdAt: { gte: day.start, lt: day.end } },
        }),
        this.prisma.webhookEvent.groupBy({
          by: ['status'],
          where: { createdAt: { gte: since24 } },
          _count: { _all: true },
        }),
        this.prisma.webhookEvent.findMany({
          where: { status: { in: ['failed', 'needs_attention'] } },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            errorMessage: true,
            createdAt: true,
            provider: true,
            eventType: true,
          },
        }),
      ]);
    const perHour = new Map(hours.map((h) => [h.h, Number(h.n)]));
    const ordersByHour = Array.from({ length: 24 }, (_, i) => {
      const start = new Date(first.getTime() + i * 3_600_000);
      const local = new Date(start.getTime() + 330 * 60_000).toISOString();
      return {
        start,
        label: `${local.slice(11, 13)}:00`,
        orders: perHour.get(local.slice(0, 13)) ?? 0,
      };
    });
    const hook = (s: string) =>
      hooks.find((h) => h.status === s)?._count._all ?? 0;
    const o = orders[0];
    return {
      asOf: now,
      today,
      orders: {
        placed: Number(o?.placed ?? 0),
        cancelled: Number(o?.cancelled ?? 0),
        businesses: Number(o?.businesses ?? 0),
      },
      tenantSalesToday: tenantSalesBuckets(sales),
      newUsersToday: newUsers,
      newBusinessesToday: newBusinesses,
      ordersByHour,
      webhooks: {
        processed: hook('processed'),
        failed: hook('failed'),
        needsAttention: hook('needs_attention'),
        pending: hook('pending') + hook('pending_retry'),
      },
      recentErrors: errors.map((e) => ({
        // Handler and provider text can echo customer details: scrubbed,
        // then capped so a long stack never lands in the UI.
        message: redactFreeText(e.errorMessage || 'Unknown error').slice(
          0,
          300,
        ),
        timestamp: e.createdAt,
        source: `${e.provider}/${e.eventType}`,
      })),
    };
  }

  async health(now = new Date()): Promise<AdminHealthDto> {
    let connected = true;
    let latencyMs = 0;
    try {
      const t = Date.now();
      await this.prisma.$queryRaw`SELECT 1`;
      latencyMs = Date.now() - t;
    } catch {
      connected = false;
    }
    const [pendingWebhooks, failedWebhooks] = await Promise.all([
      this.prisma.webhookEvent.count({
        where: { status: { in: ['pending', 'pending_retry'] } },
      }),
      this.prisma.webhookEvent.count({
        where: { status: { in: ['failed', 'needs_attention'] } },
      }),
    ]);
    const mem = process.memoryUsage();
    return {
      asOf: now,
      status: connected ? 'healthy' : 'degraded',
      uptimeSeconds: Math.round(process.uptime()),
      memory: {
        usedMb: Math.round(mem.heapUsed / 1024 / 1024),
        totalMb: Math.round(mem.heapTotal / 1024 / 1024),
        percentage: mem.heapTotal
          ? Math.round((mem.heapUsed / mem.heapTotal) * 100)
          : 0,
      },
      database: { connected, latencyMs },
      pendingWebhooks,
      failedWebhooks,
    };
  }

  // ── Billing drift (reconcile) ──────────────────────────────────────────

  async drifts(q: BillingDriftQueryDto = {}): Promise<BillingDriftListDto> {
    const status = q.status ?? 'open';
    const p = offsetPage(q.page, q.limit, 50);
    const asOf = snapshotAt(q.asOf);
    const seen = istDateRange(q.from, q.to);
    const search = searchText(q.search);
    const where: Prisma.BillingDriftWhereInput = {
      AND: [
        status === 'open'
          ? { resolvedAt: null }
          : { resolvedAt: { not: null } },
        { firstSeenAt: { lte: asOf } },
        ...(q.field ? [{ field: q.field }] : []),
        ...(seen ? [{ lastSeenAt: seen }] : []),
        ...(search
          ? [
              {
                OR: [
                  { dodoSubscriptionId: search },
                  {
                    restaurantId: {
                      in: await this.businessIdsNamed(search),
                    },
                  },
                ],
              },
            ]
          : []),
      ],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      {
        lastSeenAt: column('lastSeenAt'),
        firstSeenAt: column('firstSeenAt'),
        resolvedAt: nullsLast('resolvedAt'),
      },
      status === 'open' ? 'lastSeenAt' : 'resolvedAt',
    ) as Prisma.BillingDriftOrderByWithRelationInput[];
    const [rows, total, lastRun] = await Promise.all([
      this.prisma.billingDrift.findMany({
        where,
        orderBy,
        skip: p.skip,
        take: p.limit,
      }),
      this.prisma.billingDrift.count({ where }),
      this.prisma.platformAuditLog.findFirst({
        where: { action: 'system.billing_reconcile' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
    ]);
    const ids = [
      ...new Set(
        rows.map((r) => r.restaurantId).filter((x): x is string => !!x),
      ),
    ];
    const names = ids.length
      ? new Map(
          (
            await this.prisma.restaurant.findMany({
              where: { id: { in: ids } },
              select: { id: true, name: true },
            })
          ).map((b) => [b.id, b.name]),
        )
      : new Map<string, string>();
    return {
      data: rows.map((r): BillingDriftRowDto => ({
        id: r.id,
        subscriptionId: r.subscriptionId,
        businessId: r.restaurantId,
        businessName: r.restaurantId
          ? (names.get(r.restaurantId) ?? null)
          : null,
        dodoSubscriptionId: r.dodoSubscriptionId,
        field: r.field,
        ours: r.ours,
        theirs: r.theirs,
        firstSeenAt: r.firstSeenAt,
        lastSeenAt: r.lastSeenAt,
        resolvedAt: r.resolvedAt,
        resolution: r.resolution,
        resolutionReason: r.resolutionReason,
      })),
      lastRunAt: lastRun?.createdAt ?? null,
      total,
      page: p.page,
      limit: p.limit,
      totalPages: Math.ceil(total / p.limit),
      asOf,
    };
  }

  /** Businesses whose name contains `text` (drift rows carry only the id). */
  private async businessIdsNamed(text: string): Promise<string[]> {
    const rows = await this.prisma.restaurant.findMany({
      where: { name: { contains: text, mode: 'insensitive' } },
      select: { id: true },
      take: 200,
    });
    return rows.map((r) => r.id);
  }

  /**
   * An admin closes a finding after correcting the row (or deciding Dodo is
   * right and waiting for its webhook). Nothing about the subscription
   * changes here.
   */
  async acknowledgeDrift(
    id: string,
    reason: string,
    actor: AdminActor,
  ): Promise<BillingDriftRowDto> {
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      throw new BadRequestException('Say what you did about it.');
    }
    // The reason lands on the audit trail: no contact details there.
    if (looksLikeContactDetails(trimmed)) {
      throw new BadRequestException({
        code: 'REASON_HAS_CONTACT_DETAILS',
        message:
          'Leave emails and phone numbers out of the reason; say what you did instead.',
      });
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.billingDrift.findUnique({ where: { id } });
      if (!row) {
        throw new NotFoundException({
          code: 'BILLING_DRIFT_NOT_FOUND',
          message: 'No such finding.',
        });
      }
      if (row.resolvedAt) {
        throw new ConflictException({
          code: 'BILLING_DRIFT_CLOSED',
          message: 'That finding is already closed.',
        });
      }
      const now = new Date();
      const u = await tx.billingDrift.update({
        where: { id },
        data: {
          resolvedAt: now,
          resolution: 'acknowledged',
          resolvedBy: actor.adminId,
          resolutionReason: trimmed,
        },
      });
      await writePlatformAudit(tx, {
        actorUserId: actor.adminId,
        action: 'admin.billing.drift_acknowledged',
        targetType: 'billing_drift',
        targetId: id,
        restaurantId: row.restaurantId,
        reason: trimmed,
        before: { field: row.field, ours: row.ours, theirs: row.theirs },
        after: { resolution: 'acknowledged' },
        ip: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
      });
      return u;
    });
    return {
      id: updated.id,
      subscriptionId: updated.subscriptionId,
      businessId: updated.restaurantId,
      businessName: null,
      dodoSubscriptionId: updated.dodoSubscriptionId,
      field: updated.field,
      ours: updated.ours,
      theirs: updated.theirs,
      firstSeenAt: updated.firstSeenAt,
      lastSeenAt: updated.lastSeenAt,
      resolvedAt: updated.resolvedAt,
      resolution: updated.resolution,
      resolutionReason: updated.resolutionReason,
    };
  }

  runReconcile(actor: AdminActor): Promise<BillingReconcileResultDto> {
    return this.reconcile.runLocked(actor.adminId);
  }
}
