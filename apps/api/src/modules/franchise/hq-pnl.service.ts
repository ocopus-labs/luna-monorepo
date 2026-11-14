import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import { TenantContext } from 'src/lib/tenant';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import {
  countingFromNotes,
  franchiseRoleSeesMoney,
  hqScope,
} from 'src/lib/franchise';
import {
  formatDateOnlyInTz,
  parseDateOnlyInTz,
} from 'src/lib/common/utils/date.util';
import {
  recordExportAudit,
  type FinanceExportAudit,
} from 'src/lib/common/utils/export-audit.util';
import {
  comparisonRange,
  INTRA_GROUP_TRANSFER_HEADS,
  pnlSpanDays,
  TRANSFER_SOURCE_TYPES,
} from 'src/modules/ledger';
import { hqOutletLinks, outletsWithBooks } from './hq-outlet-access';
import {
  aggregateHqPnl,
  clipFrom,
  firstBooksDay,
  placeInWindows,
  type HqPnlDailyRow,
  type HqPnlElimDailyRow,
  type HqPnlElimRow,
  type HqPnlOutletCtx,
  type HqPnlSumRow,
  type HqPnlWindow,
} from './hq-pnl';
import type { HqPnlDto, HqPnlQueryDto } from './dto/hq-pnl.dto';

/** Longest HQ P&L range (a financial year plus a leap day), as Books. */
export const HQ_PNL_RANGE_MAX_DAYS = 366;

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const validKey = (k: string) =>
  DATE_KEY.test(k) &&
  !Number.isNaN(Date.parse(`${k}T00:00:00Z`)) &&
  new Date(`${k}T00:00:00Z`).toISOString().slice(0, 10) === k;

function rangeInvalid(details: Record<string, unknown>) {
  return new BadRequestException({
    code: 'LEDGER_RANGE_INVALID',
    message:
      'Pick a valid date range: from on or before to, as YYYY-MM-DD, at most 366 days.',
    details,
  });
}

type Window = HqPnlWindow;

/**
 * RX-44 — HQ profit and loss from the outlets' journals (retail-erp-plan §6
 * M2, lane E). Read-only.
 *
 * Tenant model, as RX-37/43: every read starts from `hqScope` (franchise
 * active, caller an active member, an area manager narrowed to its
 * outlets, caller ids intersected) and reads only `scope.reportable`
 * (covered or in grace, RX-36); outlets not on Enterprise are named in
 * `notCovered`, never read. Franchisee outlets that share only the console
 * (`hq_access = console`: sales, menu, activity) keep their books to
 * themselves: named in `consoleOnly` (as RX-43 purchasing). The journal
 * statements read several outlets' rows on purpose, so they run inside
 * `TenantContext.runCrossTenant`, filtered to the scope's ids on every
 * table, in a fixed number of statements whatever the outlet count.
 *
 * Money: the whole report is money, so a role without revenue visibility
 * (`franchiseRoleSeesMoney`) gets the outlets' names, clip and lock dates
 * only, and no journal statement runs at all.
 *
 * Arithmetic and the consolidation rules: `hq-pnl.ts`.
 */
@Injectable()
export class HqPnlService {
  constructor(private readonly prisma: PrismaService) {}

  async profitAndLoss(
    franchiseId: string,
    userId: string,
    query: HqPnlQueryDto = {},
    now: Date = new Date(),
  ): Promise<HqPnlDto> {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      activeOnly: true,
      now,
      ...(query.businessId ? { businessIds: [query.businessId] } : {}),
    });
    const money = franchiseRoleSeesMoney(scope.role);
    // The reference clock for the default range: the first outlet read.
    const refTz =
      scope.reportable[0]?.timeZone ?? scope.outlets[0]?.timeZone ?? 'UTC';
    const today = formatDateOnlyInTz(now, refTz);
    const { from, to } = HqPnlService.range(query, today);
    const cmp = query.compare ? comparisonRange(from, to, query.compare) : null;

    const consoleOnly = scope.reportable.filter(
      (o) => o.relation === 'franchisee' && o.hqAccess !== 'manager',
    );
    const reportable = scope.reportable.filter((o) => !consoleOnly.includes(o));
    const base = {
      from,
      to,
      today,
      compare: query.compare ?? null,
      comparisonFrom: cmp?.from ?? null,
      comparisonTo: cmp?.to ?? null,
      money,
      consoleOnly: consoleOnly.map((o) => ({
        businessId: o.businessId,
        name: o.name,
      })),
      // CQ-25: outlets this report (or its comparison) counts only from
      // their first whole books day in the brand. The clip is `clipFrom`
      // below; this only names it.
      // An outlet that joined after the period isn't counted at all: no note.
      countingFrom: countingFromNotes(
        reportable.flatMap((o) => {
          const firstDay = firstBooksDay(o.joinedAt, o.timeZone);
          if (firstDay > to) return [];
          const start = cmp && cmp.from < from ? cmp.from : from;
          return [
            {
              outlet: o,
              readFrom: parseDateOnlyInTz(start, o.timeZone),
              firstDay,
              clip: 'books' as const,
            },
          ];
        }),
      ),
      coverage: scope.coverage,
      notCovered: scope.uncovered.map((o) => ({
        businessId: o.businessId,
        name: o.name,
      })),
    };
    if (!reportable.length) return { ...base, outlets: [], currencies: [] };

    const ids = reportable.map((o) => o.businessId);
    const [links, locks, booksOn] = await Promise.all([
      hqOutletLinks(this.prisma, scope, reportable),
      TenantContext.runCrossTenant(() =>
        this.prisma.ledgerPeriodLock.findMany({
          where: { businessId: { in: ids } },
          select: { businessId: true, lockedThrough: true },
        }),
      ),
      outletsWithBooks(this.prisma, ids),
    ]);
    const lockOf = new Map(
      locks.map((l) => [
        l.businessId,
        l.lockedThrough.toISOString().slice(0, 10),
      ]),
    );
    const outlets = reportable.map((o): HqPnlOutletCtx => {
      const first = firstBooksDay(o.joinedAt, o.timeZone);
      return {
        businessId: o.businessId,
        name: o.name,
        kind: o.kind === 'warehouse' ? 'warehouse' : 'store',
        currency: o.currency,
        coverage: o.coverage === 'grace' ? 'grace' : 'covered',
        graceUntil: o.graceUntil?.toISOString() ?? null,
        // RX-45: the outlet's Books open only where its Books feature is
        // on (the journal is kept regardless, so HQ has figures even when
        // the outlet's own Books screens are switched off).
        link: booksOn.has(o.businessId)
          ? (links.get(o.businessId) ?? null)
          : null,
        booksOn: booksOn.has(o.businessId),
        timeZone: o.timeZone,
        from: clipFrom(from, to, first),
        comparisonFrom: cmp ? clipFrom(cmp.from, cmp.to, first) : null,
        lockedThrough: lockOf.get(o.businessId) ?? null,
      };
    });

    let sums: HqPnlSumRow[] = [];
    let elims: HqPnlElimRow[] = [];
    if (money) {
      const windows: Window[] = [];
      for (const o of outlets) {
        if (o.from)
          windows.push({
            businessId: o.businessId,
            win: 'cur',
            currency: o.currency,
            from: o.from,
            to,
          });
        if (cmp && o.comparisonFrom)
          windows.push({
            businessId: o.businessId,
            win: 'cmp',
            currency: o.currency,
            from: o.comparisonFrom,
            to: cmp.to,
          });
      }
      if (windows.length) [sums, elims] = await this.read(ids, windows);
    }

    const agg = aggregateHqPnl({
      outlets,
      sums,
      elims,
      to,
      compare: !!cmp,
      money,
    });
    return { ...base, ...agg };
  }

  /** The request's range, or this month to today on the reference clock. */
  private static range(
    q: HqPnlQueryDto,
    today: string,
  ): { from: string; to: string } {
    if (!q.from && !q.to) return { from: `${today.slice(0, 7)}-01`, to: today };
    const { from, to } = q;
    if (
      !from ||
      !to ||
      !validKey(from) ||
      !validKey(to) ||
      from > to ||
      pnlSpanDays(from, to) > HQ_PNL_RANGE_MAX_DAYS
    ) {
      throw rangeInvalid({ from: from ?? null, to: to ?? null });
    }
    return { from, to };
  }

  /**
   * Two statements, then each daily row is placed in its outlet's windows
   * here (`placeInWindows`): per head and books day, the income and expense
   * sums of the report's outlets; and per head, day and transfer pair, the
   * intra-group transfer lines whose both outlets are in the report. Both
   * filter on the scope's ids and the period's (and comparison's) date span
   * only: plain, sargable predicates the planner estimates well (a join on
   * a VALUES list of per-outlet windows made it misjudge the row count and
   * sort 300k lines to disk at 50 outlets).
   */
  private async read(
    ids: string[],
    windows: Window[],
  ): Promise<[HqPnlSumRow[], HqPnlElimRow[]]> {
    const spanOf = (win: 'cur' | 'cmp') => {
      const ws = windows.filter((w) => w.win === win);
      if (!ws.length) return null;
      return {
        from: ws.reduce((m, w) => (w.from < m ? w.from : m), ws[0].from),
        to: ws.reduce((m, w) => (w.to > m ? w.to : m), ws[0].to),
      };
    };
    const spans = [spanOf('cur'), spanOf('cmp')].filter(
      (s): s is { from: string; to: string } => !!s,
    );
    const dates = Prisma.join(
      spans.map(
        (s) =>
          Prisma.sql`e.entry_date BETWEEN ${s.from}::date AND ${s.to}::date`,
      ),
      ' OR ',
    );
    const run = limitConcurrency(dbFanoutLimit());
    const [daily, elimDaily] = await TenantContext.runCrossTenant(() =>
      Promise.all([
        run(() =>
          this.prisma.$queryRaw<HqPnlDailyRow[]>(Prisma.sql`
            SELECT s.business_id, s.currency, s.entry_date,
                   a.code, a.name, a.type, a.group_code, s.debit, s.credit
              FROM (
                SELECT e.business_id, e.currency, e.entry_date, l.account_id,
                       SUM(l.debit) AS debit, SUM(l.credit) AS credit
                  FROM journal_entries e
                  JOIN journal_lines l
                    ON l.entry_id = e.id AND l.business_id = e.business_id
                 WHERE e.business_id = ANY(${ids}::text[]) AND (${dates})
                 GROUP BY e.business_id, e.currency, e.entry_date, l.account_id
              ) s
              JOIN ledger_accounts a
                ON a.id = s.account_id AND a.business_id = s.business_id
             WHERE a.business_id = ANY(${ids}::text[])
               AND a.type IN ('income', 'expense')`),
        ),
        run(() =>
          this.prisma.$queryRaw<HqPnlElimDailyRow[]>(Prisma.sql`
            SELECT e.business_id, e.currency, e.entry_date,
                   t.business_id AS from_id, t.to_business_id AS to_id,
                   a.code, a.type, a.group_code,
                   SUM(l.debit) AS debit, SUM(l.credit) AS credit
              FROM journal_entries e
              JOIN stock_transfers t
                ON t.id = e.source_id
               AND t.business_id = ANY(${ids}::text[])
               AND t.to_business_id = ANY(${ids}::text[])
               AND (t.business_id = e.business_id OR t.to_business_id = e.business_id)
              JOIN journal_lines l
                ON l.entry_id = e.id AND l.business_id = e.business_id
              JOIN ledger_accounts a
                ON a.id = l.account_id AND a.business_id = e.business_id
             WHERE e.business_id = ANY(${ids}::text[]) AND (${dates})
               AND e.source_type IN (${Prisma.join([...TRANSFER_SOURCE_TYPES])})
               AND a.code IN (${Prisma.join([...INTRA_GROUP_TRANSFER_HEADS])})
             GROUP BY e.business_id, e.currency, e.entry_date,
                      t.business_id, t.to_business_id, a.code, a.type, a.group_code
            UNION ALL
            -- Short pieces on an invoice transfer are a real loss to the
            -- brand: the source's cost of goods counted them, the credit
            -- note took back only their price. Keep their cost (value_short,
            -- at the source's cost) in the brand's cost of sales from the
            -- credit note's books day: a negative cost elimination, signed
            -- like the credit note line (a reversal un-keeps it).
            SELECT e.business_id, e.currency, e.entry_date,
                   t.business_id AS from_id, t.to_business_id AS to_id,
                   'cogs' AS code, 'expense' AS type, 'direct_expenses' AS group_code,
                   0 AS debit,
                   SUM(sign(l.debit - l.credit) * t.value_short) AS credit
              FROM (
                -- Few rows: short invoice transfers inside the report; their
                -- entries come by (business, source type, source id).
                SELECT id, business_id, to_business_id, value_short
                  FROM stock_transfers
                 WHERE business_id = ANY(${ids}::text[])
                   AND to_business_id = ANY(${ids}::text[])
                   AND document_kind = 'invoice'
                   AND value_short > 0
                 OFFSET 0
              ) t
              JOIN journal_entries e
                ON e.business_id = t.business_id
               AND e.source_type = 'transfer_invoice'
               AND e.source_id = t.id
              JOIN journal_lines l
                ON l.entry_id = e.id AND l.business_id = e.business_id
              JOIN ledger_accounts a
                ON a.id = l.account_id AND a.business_id = e.business_id
             WHERE e.business_id = ANY(${ids}::text[]) AND (${dates})
               AND a.code = 'sales_returns.branch_transfer'
             GROUP BY e.business_id, e.currency, e.entry_date,
                      t.business_id, t.to_business_id`),
        ),
      ]),
    );
    return [placeInWindows(daily, windows), placeInWindows(elimDaily, windows)];
  }

  /**
   * One tenant `audit_logs` row per outlet in the export (who exported which
   * books figures of theirs, never the rows), as Books exports do.
   */
  async recordExport(
    report: HqPnlDto,
    e: Omit<FinanceExportAudit, 'businessId' | 'kind' | 'from' | 'to'>,
  ): Promise<void> {
    const read = report.outlets.filter((o) => o.from);
    if (!read.length) return;
    const run = limitConcurrency(dbFanoutLimit());
    await TenantContext.runCrossTenant(() =>
      Promise.all(
        read.map((o) =>
          run(() =>
            recordExportAudit(this.prisma, {
              ...e,
              businessId: o.businessId,
              kind: 'hq_profit_and_loss',
              // The days of this outlet's books HQ read (clipped at the join).
              from: o.from,
              to: report.to,
              ...(o.comparisonFrom && report.comparisonTo
                ? {
                    filters: {
                      ...e.filters,
                      comparisonFrom: o.comparisonFrom,
                      comparisonTo: report.comparisonTo,
                    },
                  }
                : {}),
            }),
          ),
        ),
      ),
    );
  }
}
