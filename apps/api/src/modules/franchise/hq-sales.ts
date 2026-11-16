import { countVisibleMembers } from './hq-members';
import { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma';
import {
  addDaysInTz,
  formatDateOnlyInTz,
} from 'src/lib/common/utils/date.util';
import {
  changeOf,
  compareWindows,
  dayKeys,
  isToday,
  resolveAnalyticsRange,
  rollupPlan,
  rolledSalesFigures,
  type AnalyticsRangeQuery,
  type CompareMode,
  type InstantWindow,
  type RollupPlan,
  type RolledQuery,
  type SalesFigures,
} from 'src/lib/reporting';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import {
  countingFromNotes,
  franchiseRoleSeesMoney,
  hqScope,
  type HqOutlet,
  type HqScope,
} from 'src/lib/franchise';
import type {
  FranchiseAnalyticsDto,
  FranchiseCompareCurrencyDto,
  FranchiseCompareDto,
  FranchiseCompareOutletDto,
  FranchiseSalesChangeDto,
  FranchiseSalesFiguresDto,
} from './dto/franchise-response.dto';

/**
 * HQ sales reads (franchise-plan B4, RX-34 clipping, RX-36 coverage, RX-37
 * HQ API): every outlet in the caller's `hqScope`, each read on its own
 * clock and currency through the one definition of sales (`lib/reporting`),
 * closed days from the `sales_daily` rollup and the rest live. Moved out of
 * `FranchiseService` (verbatim) so the RX-37 HQ endpoints share the same
 * outlet windows and join clipping.
 */

/** Outlets read at once by one franchise analytics request (B4). */
export const outletFanout = () => Math.max(1, Math.floor(dbFanoutLimit() / 2));

export const D = (n: number) => new Prisma.Decimal(n);
export const r2 = (d: Prisma.Decimal) =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();

/** Σ of rounded per-outlet figures in ONE currency (callers group first). */
export function sumFigures(
  parts: FranchiseSalesFiguresDto[],
): FranchiseSalesFiguresDto {
  let net = D(0);
  let gross = D(0);
  let refunds = D(0);
  let tax = D(0);
  let bills = 0;
  let notes = 0;
  for (const p of parts) {
    net = net.plus(p.netSales);
    gross = gross.plus(p.grossSales);
    refunds = refunds.plus(p.refunds);
    tax = tax.plus(p.tax);
    bills += p.bills;
    notes += p.creditNotes;
  }
  return {
    netSales: r2(net),
    grossSales: r2(gross),
    refunds: r2(refunds),
    tax: r2(tax),
    bills,
    creditNotes: notes,
    averageBill: bills > 0 ? r2(gross.dividedBy(bills)) : null,
  };
}

export function figuresDto(f: SalesFigures): FranchiseSalesFiguresDto {
  return {
    netSales: f.netSales,
    grossSales: f.grossSales,
    refunds: f.refunds,
    tax: f.tax,
    bills: f.bills,
    creditNotes: f.creditNotes,
    averageBill: f.averageBill,
  };
}

export function salesChange(
  cur: FranchiseSalesFiguresDto,
  prev: FranchiseSalesFiguresDto,
): FranchiseSalesChangeDto {
  return {
    netSales: changeOf(cur.netSales, prev.netSales),
    grossSales: changeOf(cur.grossSales, prev.grossSales),
    refunds: changeOf(cur.refunds, prev.refunds),
    bills: changeOf(cur.bills, prev.bills),
    averageBill:
      cur.averageBill !== null && prev.averageBill !== null
        ? changeOf(cur.averageBill, prev.averageBill)
        : null,
  };
}

/** One outlet of a franchise, with its range on its own clock (B4). */
export interface OutletRange {
  id: string;
  name: string;
  currency: string;
  timeZone: string;
  from: string;
  to: string;
  /** Today's key on the outlet's clock (never read from the rollup). */
  today: string;
  /** The current window: the range, cut at now (empty for a future range) and never before `visibleFrom`. */
  current: InstantWindow;
  /** RX-34: when the outlet joined (the counting-from note names it). */
  joinedAt: Date;
  /** ML-1: HQ reads nothing at the outlet before this (`HqOutlet.visibleFrom`). */
  visibleFrom: Date;
  /** CQ-25: when its business was created (a later join hides history). */
  createdAt: Date;
  relation: HqOutlet['relation'];
  /** RX-36: reported outlets are covered or in their read-only grace. */
  coverage: 'covered' | 'grace';
  graceUntil: Date | null;
}

/** RX-36: what an HQ read says about coverage (reported vs left out). */
export interface ScopeCoverage {
  coverage: HqScope['coverage'];
  notCovered: Array<{ businessId: string; name: string }>;
}

/** The franchise HQ sales reader (stateless; one per request is fine). */
export class HqSalesReader {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Franchise sales (B4), on the one definition of sales (`lib/reporting`):
   * invoices by tax point `COALESCE(supplied_at, invoiced_at, created_at)`,
   * credit notes in the period they were issued, cancelled and unsettled
   * orders never counted. Each outlet is read in **its own timezone** (the
   * range's dates are its local dates) and **its own currency**; totals are
   * one row per currency, never a cross-currency sum. Closed days come from
   * the `sales_daily` rollup and the rest live (`rolledSalesFigures`), so no
   * order rows are loaded into memory. Range ≤ 366 days.
   *
   * Money is left out (null, `money: false`) for a franchise role without
   * revenue visibility (`franchiseRoleSeesMoney`).
   */
  async getAggregatedAnalytics(
    franchiseId: string,
    userId: string,
    query: AnalyticsRangeQuery = {},
    now: Date = new Date(),
  ): Promise<FranchiseAnalyticsDto> {
    const { money, role, outlets, coverage, notCovered } =
      await this.scopedRanges(franchiseId, userId, query, now);

    const run = limitConcurrency(outletFanout());
    const [sales, orders, totalStaff] = await Promise.all([
      this.salesOf(
        money,
        outlets.map(
          (o) => () =>
            run(() =>
              this.outletSales(
                o,
                o.from,
                o.to,
                o.today,
                o.current.end,
                o.visibleFrom,
              ),
            ),
        ),
      ),
      this.ordersPlaced(outlets.map((o) => ({ id: o.id, ...o.current }))),
      // RX-42: the members the caller may see (an area manager's count
      // never reveals the brand's whole roster).
      countVisibleMembers(this.prisma, franchiseId, userId, role),
    ]);

    const rows = outlets.map((o, i) => {
      const f = sales?.[i];
      return {
        businessId: o.id,
        name: o.name,
        currency: o.currency,
        timeZone: o.timeZone,
        from: o.from,
        to: o.to,
        orders: orders.get(o.id) ?? 0,
        sales: f ? figuresDto(f) : null,
        excluded: f ? { ...f.excluded } : null,
        coverage: o.coverage,
        graceUntil: o.graceUntil?.toISOString() ?? null,
      };
    });

    const byCurrency = money
      ? [...this.groupByCurrency(rows).entries()].map(([currency, group]) => ({
          currency,
          outlets: group.length,
          sales: sumFigures(group.flatMap((r) => (r.sales ? [r.sales] : []))),
        }))
      : [];

    return {
      asOf: now.toISOString(),
      money,
      totalLocations: outlets.length,
      totalStaff,
      totalOrders: rows.reduce((n, r) => n + r.orders, 0),
      byCurrency,
      outlets: rows,
      coverage,
      notCovered,
    };
  }

  /**
   * Outlets compared (B4): per currency, each outlet's figures against the
   * comparison window (`compareWindows`: today vs the same weekday last week
   * up to now's time of day; any other range vs the previous period, or
   * `compare=week`), with the change (`changeOf`), its share of the
   * currency's net sales and its rank. Same sales definition, timezone and
   * money rules as `getAggregatedAnalytics`.
   */
  async getLocationComparison(
    franchiseId: string,
    userId: string,
    query: AnalyticsRangeQuery & { compare?: CompareMode } = {},
    now: Date = new Date(),
    opts: { openRangeIsPartial?: boolean } = {},
  ): Promise<FranchiseCompareDto> {
    // HQ Today cuts both sides at now's time of day by design, so an open
    // day alone isn't "partial" there (QA HQ-6); only a clipped join is.
    const openPartial = opts.openRangeIsPartial ?? true;
    const isPartial = (cutoff: unknown, joinedAt: Date, previousStart: Date) =>
      (openPartial && cutoff !== null) || joinedAt > previousStart;
    const { money, outlets, coverage, notCovered } = await this.scopedRanges(
      franchiseId,
      userId,
      query,
      now,
    );
    const ranges = outlets.map((o) =>
      parseFinanceRange(o.from, o.to, o.timeZone),
    );
    // One mode for every outlet: the same dates can be today on one clock
    // and tomorrow on another, and a currency total must not mix previous
    // windows built on different rules. Default as `compareWindows` does:
    // a day that is today (on any outlet's clock) vs the same weekday last
    // week, anything else vs the previous period.
    const mode: CompareMode =
      query.compare ?? (ranges.some((r) => isToday(r, now)) ? 'week' : 'prev');
    const cmps = ranges.map((r) => {
      const cmp = compareWindows(r, mode, now);
      // `compareWindows` cuts the previous side only when the range holds
      // now. A range not started yet on this clock (today elsewhere) must
      // still stop at now − shift, or an empty day is set against a whole one.
      const shift = mode === 'week' ? 7 : dayKeys(r.from, r.to).length;
      const cap = addDaysInTz(now, -shift, r.timeZone);
      if (cmp.previous.end > cap) {
        cmp.previous.end = cap < cmp.previous.start ? cmp.previous.start : cap;
      }
      return cmp;
    });
    const head =
      cmps[0] ??
      compareWindows(resolveAnalyticsRange(query, 'UTC', now), mode, now);

    const run = limitConcurrency(outletFanout());
    const [current, previous, ordersNow, ordersPrev] = await Promise.all([
      this.salesOf(
        money,
        outlets.map(
          (o) => () =>
            run(() =>
              this.outletSales(
                o,
                o.from,
                o.to,
                o.today,
                o.current.end,
                o.visibleFrom,
              ),
            ),
        ),
      ),
      this.salesOf(
        money,
        outlets.map(
          (o, i) => () =>
            run(() =>
              this.outletSales(
                o,
                cmps[i].previous.from,
                cmps[i].previous.to,
                o.today,
                cmps[i].previous.end,
                o.visibleFrom,
              ),
            ),
        ),
      ),
      this.ordersPlaced(outlets.map((o) => ({ id: o.id, ...o.current }))),
      this.ordersPlaced(
        outlets.map((o, i) => ({
          id: o.id,
          start:
            cmps[i].previous.start < o.visibleFrom
              ? o.visibleFrom
              : cmps[i].previous.start,
          end: cmps[i].previous.end,
        })),
      ),
    ]);

    const rows = outlets.map((o, i) => {
      const curF = current?.[i];
      const prevF = previous?.[i];
      const cur = curF ? figuresDto(curF) : null;
      const prev = prevF ? figuresDto(prevF) : null;
      const n = ordersNow.get(o.id) ?? 0;
      const row: FranchiseCompareOutletDto = {
        businessId: o.id,
        name: o.name,
        timeZone: o.timeZone,
        from: o.from,
        to: o.to,
        previousFrom: cmps[i].previous.from,
        previousTo: cmps[i].previous.to,
        orders: n,
        ordersChange: changeOf(n, ordersPrev.get(o.id) ?? 0),
        sales: cur,
        change: cur && prev ? salesChange(cur, prev) : null,
        sharePct: null,
        rank: 0,
        // Also partial when the outlet joined after the comparison window
        // began (RX-34): that side is clipped, so its change is not like
        // for like.
        partial: isPartial(
          cmps[i].cutoff,
          o.visibleFrom,
          cmps[i].previous.start,
        ),
        coverage: o.coverage,
        graceUntil: o.graceUntil?.toISOString() ?? null,
      };
      return { currency: o.currency, row, prev };
    });

    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const g = groups.get(r.currency);
      if (g) g.push(r);
      else groups.set(r.currency, [r]);
    }

    const currencies: FranchiseCompareCurrencyDto[] = [...groups.entries()].map(
      ([currency, group]) => {
        const outletRows = group.map((g) => g.row);
        const total = money
          ? sumFigures(outletRows.flatMap((r) => (r.sales ? [r.sales] : [])))
          : null;
        const prevTotal = money
          ? sumFigures(group.flatMap((g) => (g.prev ? [g.prev] : [])))
          : null;
        for (const r of outletRows) {
          r.sharePct =
            total && r.sales && total.netSales > 0
              ? D(r.sales.netSales)
                  .dividedBy(total.netSales)
                  .times(100)
                  .toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP)
                  .toNumber()
              : null;
        }
        const ranked = [...outletRows].sort((a, b) =>
          money
            ? (b.sales?.netSales ?? 0) - (a.sales?.netSales ?? 0) ||
              a.name.localeCompare(b.name)
            : b.orders - a.orders || a.name.localeCompare(b.name),
        );
        ranked.forEach((r, i) => (r.rank = i + 1));
        return {
          currency,
          sales: total,
          change: total && prevTotal ? salesChange(total, prevTotal) : null,
          outlets: ranked,
        };
      },
    );

    return {
      asOf: now.toISOString(),
      money,
      mode: head.mode,
      partial: cmps.some((c, i) =>
        isPartial(c.cutoff, outlets[i].visibleFrom, c.previous.start),
      ),
      currencies,
      // CQ-25: each side starts at the earlier of the range and its
      // comparison window; an outlet that joined after that is named.
      countingFrom: countingFromNotes(
        outlets.map((o, i) => ({
          outlet: { ...o, businessId: o.id },
          readFrom:
            ranges[i].start < cmps[i].previous.start
              ? ranges[i].start
              : cmps[i].previous.start,
          firstDay: formatDateOnlyInTz(o.visibleFrom, o.timeZone),
          clip: 'instant' as const,
        })),
      ),
      coverage,
      notCovered,
    };
  }

  /**
   * The franchise's active outlets, each with the requested range resolved
   * on its own clock (`resolveAnalyticsRange`: 400 FINANCE_RANGE_INVALID on
   * a bad or > 366-day range). The range is validated even with no outlet.
   */
  async scopedRanges(
    franchiseId: string,
    userId: string,
    query: AnalyticsRangeQuery,
    now: Date,
    businessIds?: readonly string[],
  ): Promise<
    { money: boolean; role: string; outlets: OutletRange[] } & ScopeCoverage
  > {
    // RX-34: the caller's HQ scope (membership, area, joined_at), active
    // outlets only. The range is validated even with no outlet. RX-37:
    // caller-supplied outlet ids are intersected with it (never trusted).
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      activeOnly: true,
      now,
      ...(businessIds ? { businessIds } : {}),
    });
    resolveAnalyticsRange(query, 'UTC', now);
    // RX-36: only covered outlets (and those in their read-only grace) are
    // read; the rest are named as "Not on Enterprise", with no figures.
    return {
      money: franchiseRoleSeesMoney(scope.role),
      role: scope.role,
      outlets: this.outletRanges(scope.reportable, query, now),
      coverage: scope.coverage,
      notCovered: scope.uncovered.map((o) => ({
        businessId: o.businessId,
        name: o.name,
      })),
    };
  }

  outletRanges(
    outlets: readonly HqOutlet[],
    query: AnalyticsRangeQuery,
    now: Date,
  ): OutletRange[] {
    return outlets.map((b) => {
      const timeZone = b.timeZone;
      const range = resolveAnalyticsRange(query, timeZone, now);
      const end = now < range.end ? now : range.end;
      // Never before what HQ may read (ML-1 `visibleFrom`), never past now.
      let start = range.start < b.visibleFrom ? b.visibleFrom : range.start;
      if (start > end) start = end;
      return {
        id: b.businessId,
        name: b.name,
        currency: b.currency,
        timeZone,
        from: range.from,
        to: range.to,
        today: formatDateOnlyInTz(now, timeZone),
        current: { start, end },
        joinedAt: b.joinedAt,
        visibleFrom: b.visibleFrom,
        createdAt: b.createdAt,
        relation: b.relation,
        coverage: b.coverage === 'grace' ? 'grace' : 'covered',
        graceUntil: b.graceUntil,
      };
    });
  }

  /**
   * One outlet's sales over local days `from..to` up to the instant `cutEnd`
   * (the range's end, now for an open range, or its comparison window cut
   * at the same time of day): rolled-up closed days plus live windows
   * (`rolledSalesFigures`). Days after the one holding `cutEnd` are never
   * read (a range can end in the future: "this week", "this month"), and the
   * day holding it is read live up to `cutEnd`.
   */
  async outletSales(
    o: Pick<OutletRange, 'id' | 'currency' | 'timeZone'>,
    rangeFrom: string,
    to: string,
    today: string,
    cutEnd: Date,
    notBefore?: Date,
  ): Promise<SalesFigures> {
    const { rq, plan } = await this.outletPlan(
      o,
      rangeFrom,
      to,
      today,
      cutEnd,
      notBefore,
    );
    return rolledSalesFigures(this.prisma, rq, plan);
  }

  /**
   * The rollup plan behind `outletSales` (RX-37: shared by the HQ trend and
   * top items, so every HQ figure reads the same days and live windows):
   * the outlet's query (`rq.from..rq.to`, clipped at the join and at
   * `cutEnd`) and which of those days come from the rollup and which live.
   * A window wholly before the join or not started yet is one empty live
   * window.
   */
  async outletPlan(
    o: Pick<OutletRange, 'id' | 'currency' | 'timeZone'>,
    rangeFrom: string,
    to: string,
    today: string,
    cutEnd: Date,
    notBefore?: Date,
  ): Promise<{ rq: RolledQuery; plan: RollupPlan }> {
    // RX-34 joined_at clipping: local days before the join day are never
    // read, and the join day only from the join instant (a live window).
    const joinKey = notBefore
      ? formatDateOnlyInTz(notBefore, o.timeZone)
      : null;
    const from = joinKey && joinKey > rangeFrom ? joinKey : rangeFrom;
    const base = {
      businessId: o.id,
      currency: o.currency,
      timeZone: o.timeZone,
      from,
      today,
    };
    if (from > to || (notBefore && cutEnd <= notBefore)) {
      // The whole window is before the join: an empty live window.
      const day = parseFinanceRange(to, to, o.timeZone);
      return {
        rq: { ...base, from: to, to },
        plan: {
          rolled: [],
          live: [{ from: to, to, start: day.start, end: day.start }],
        },
      };
    }
    const first = parseFinanceRange(from, from, o.timeZone);
    if (cutEnd <= first.start) {
      // Nothing of the window has happened yet: an empty live window.
      return {
        rq: { ...base, to: from },
        plan: {
          rolled: [],
          live: [{ from, to: from, start: first.start, end: first.start }],
        },
      };
    }
    // The last local day the window reaches: the one holding the instant
    // just before `cutEnd`, never past `to`.
    const reach = formatDateOnlyInTz(
      new Date(cutEnd.getTime() - 1),
      o.timeZone,
    );
    const lastKey = reach < to ? reach : to;
    const rq = { ...base, to: lastKey };
    const plan = await rollupPlan(this.prisma, rq);
    const lastDay = parseFinanceRange(lastKey, lastKey, o.timeZone);
    if (cutEnd < lastDay.end) {
      const rolledAt = plan.rolled.indexOf(lastKey);
      if (rolledAt >= 0) {
        plan.rolled.splice(rolledAt, 1);
        plan.live.push({
          from: lastKey,
          to: lastKey,
          start: lastDay.start,
          end: cutEnd,
        });
      } else {
        const run = plan.live.find((r) => r.to === lastKey);
        if (run) run.end = cutEnd;
      }
    }
    if (notBefore && joinKey === from) {
      const joinDay = parseFinanceRange(joinKey, joinKey, o.timeZone);
      if (notBefore > joinDay.start) {
        const rolledAt = plan.rolled.indexOf(joinKey);
        if (rolledAt >= 0) {
          plan.rolled.splice(rolledAt, 1);
          plan.live.push({
            from: joinKey,
            to: joinKey,
            start: notBefore,
            end: cutEnd < joinDay.end ? cutEnd : joinDay.end,
          });
        } else {
          const run = plan.live.find((r) => r.from === joinKey);
          if (run && run.start < notBefore) run.start = notBefore;
        }
      }
    }
    return { rq, plan };
  }

  /**
   * Orders placed (not cancelled, not deleted) per outlet in its own window,
   * in one statement: an operational count, shown to every member.
   */
  async ordersPlaced(
    windows: { id: string; start: Date; end: Date }[],
  ): Promise<Map<string, number>> {
    if (!windows.length) return new Map();
    const values = Prisma.join(
      windows.map(
        (w) =>
          Prisma.sql`(${w.id}::text, ${w.start}::timestamp, ${w.end}::timestamp)`,
      ),
    );
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; orders: number }>
    >(Prisma.sql`
      SELECT w.id, COUNT(o.id)::int AS orders
      FROM (VALUES ${values}) AS w(id, s, e)
      LEFT JOIN orders o
        ON o.business_id = w.id
       AND o.deleted_at IS NULL
       AND o.status <> 'cancelled'
       AND o.created_at >= w.s AND o.created_at < w.e
      GROUP BY w.id`);
    return new Map(rows.map((r) => [r.id, Number(r.orders)]));
  }

  /** Every outlet's sales, or null (no queries) without revenue visibility. */
  async salesOf(
    money: boolean,
    tasks: Array<() => Promise<SalesFigures>>,
  ): Promise<SalesFigures[] | null> {
    if (!money) return null;
    return Promise.all(tasks.map((t) => t()));
  }

  groupByCurrency<T extends { currency: string }>(rows: T[]): Map<string, T[]> {
    const out = new Map<string, T[]>();
    for (const r of [...rows].sort((a, b) =>
      a.currency.localeCompare(b.currency),
    )) {
      const g = out.get(r.currency);
      if (g) g.push(r);
      else out.set(r.currency, [r]);
    }
    return out;
  }
}
