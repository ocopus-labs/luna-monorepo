import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { featureSwitchedOn } from '@ocopus/domain';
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
import { financialYearStart, fyStartMonthOf } from 'src/modules/ledger';
import { hqOutletLinks } from './hq-outlet-access';
import { firstBooksDay } from './hq-pnl';
import {
  aggregateHqBalanceSheet,
  type HqBsOutletCtx,
  type HqBsSumRow,
} from './hq-balance-sheet';
import type {
  HqBalanceSheetDto,
  HqBalanceSheetQueryDto,
} from './dto/hq-balance-sheet.dto';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const validKey = (k: string) =>
  DATE_KEY.test(k) &&
  new Date(`${k}T00:00:00Z`).toISOString().slice(0, 10) === k;

/**
 * RX-45 — HQ balance sheet from the outlets' journals (HQ › Balance sheet).
 * Read-only. Tenant model as RX-44's P&L: every read starts from `hqScope`
 * (franchise active, caller an active member, an area manager narrowed to
 * its outlets, caller ids intersected) and reads only `scope.reportable`
 * (Enterprise covered or in grace; the rest named in `notCovered`);
 * franchisee outlets that share only the console keep their books
 * (`consoleOnly`). The journal statements read several outlets' rows on
 * purpose, inside `TenantContext.runCrossTenant`, filtered to the scope's
 * ids on every table, in two statements whatever the outlet count. A role
 * without revenue visibility gets names only and no journal statement runs.
 * Arithmetic and the elimination rule: `hq-balance-sheet.ts`.
 */
@Injectable()
export class HqBalanceSheetService {
  constructor(private readonly prisma: PrismaService) {}

  async balanceSheet(
    franchiseId: string,
    userId: string,
    query: HqBalanceSheetQueryDto = {},
    now: Date = new Date(),
  ): Promise<HqBalanceSheetDto> {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      activeOnly: true,
      now,
      ...(query.businessId ? { businessIds: [query.businessId] } : {}),
    });
    const money = franchiseRoleSeesMoney(scope.role);
    const refTz =
      scope.reportable[0]?.timeZone ?? scope.outlets[0]?.timeZone ?? 'UTC';
    const today = formatDateOnlyInTz(now, refTz);
    const asOf = query.asOf ?? today;
    if (!validKey(asOf)) {
      throw new BadRequestException({
        code: 'LEDGER_RANGE_INVALID',
        message: 'Pick a valid date as YYYY-MM-DD.',
        details: { asOf },
      });
    }
    const consoleOnly = scope.reportable.filter(
      (o) => o.relation === 'franchisee' && o.hqAccess !== 'manager',
    );
    const reportable = scope.reportable.filter((o) => !consoleOnly.includes(o));
    const base = {
      asOf,
      today,
      money,
      consoleOnly: consoleOnly.map((o) => ({
        businessId: o.businessId,
        name: o.name,
      })),
      coverage: scope.coverage,
      notCovered: scope.uncovered.map((o) => ({
        businessId: o.businessId,
        name: o.name,
      })),
    };
    if (!reportable.length) {
      return { ...base, countingFrom: [], outlets: [], currencies: [] };
    }

    const ids = reportable.map((o) => o.businessId);
    const [links, locks, rows] = await Promise.all([
      hqOutletLinks(this.prisma, scope, reportable),
      TenantContext.runCrossTenant(() =>
        this.prisma.ledgerPeriodLock.findMany({
          where: { businessId: { in: ids } },
          select: { businessId: true, lockedThrough: true },
        }),
      ),
      TenantContext.runCrossTenant(() =>
        this.prisma.business.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            settings: true,
            address: true,
            currency: true,
            enabledFeatures: true,
          },
        }),
      ),
    ]);
    const lockOf = new Map(
      locks.map((l) => [
        l.businessId,
        l.lockedThrough.toISOString().slice(0, 10),
      ]),
    );
    const fyOf = new Map(rows.map((b) => [b.id, fyStartMonthOf(b)]));
    const booksOn = new Set(
      rows
        .filter((b) =>
          featureSwitchedOn('accounting-ledgers', b.enabledFeatures ?? []),
        )
        .map((b) => b.id),
    );
    const outlets = reportable.map((o): HqBsOutletCtx => ({
      businessId: o.businessId,
      name: o.name,
      kind: o.kind === 'warehouse' ? 'warehouse' : 'store',
      currency: o.currency,
      coverage: o.coverage === 'grace' ? 'grace' : 'covered',
      graceUntil: o.graceUntil?.toISOString() ?? null,
      link: booksOn.has(o.businessId)
        ? (links.get(o.businessId) ?? null)
        : null,
      booksOn: booksOn.has(o.businessId),
      included: firstBooksDay(o.joinedAt, o.timeZone) <= asOf,
      lockedThrough: lockOf.get(o.businessId) ?? null,
    }));
    let sums: HqBsSumRow[] = [];
    const read = outlets.filter((o) => o.included);
    if (money && read.length) {
      // The current-year profit line reads from the year's first day or the
      // first whole books day in the brand, whichever is later (RX-34: HQ
      // never reads an outlet's flows from before it joined); what came
      // before is in "profit brought forward", one position figure.
      const firstOf = new Map(
        reportable.map((o) => [
          o.businessId,
          firstBooksDay(o.joinedAt, o.timeZone),
        ]),
      );
      const yearStartOf = new Map(
        read.map((o) => {
          const fy = financialYearStart(asOf, fyOf.get(o.businessId) ?? 4);
          const first = firstOf.get(o.businessId) ?? fy;
          return [o.businessId, first > fy ? first : fy];
        }),
      );
      const currencyOf = new Map(read.map((o) => [o.businessId, o.currency]));
      sums = await this.read(
        read.map((o) => o.businessId),
        asOf,
        yearStartOf,
        currencyOf,
      );
    }
    // CQ-25: positions are as of the date; the year's profit line counts an
    // outlet only from its first whole books day in the brand (`yearStartOf`
    // above). Name the outlets where that cuts into the year.
    const countingFrom = countingFromNotes(
      reportable.flatMap((o) =>
        firstBooksDay(o.joinedAt, o.timeZone) <= asOf
          ? [
              {
                outlet: o,
                readFrom: parseDateOnlyInTz(
                  financialYearStart(asOf, fyOf.get(o.businessId) ?? 4),
                  o.timeZone,
                ),
                firstDay: firstBooksDay(o.joinedAt, o.timeZone),
                clip: 'books' as const,
              },
            ]
          : [],
      ),
    );
    return {
      ...base,
      countingFrom,
      ...aggregateHqBalanceSheet({ outlets, sums, money }),
    };
  }

  /**
   * Two statements: every head's sums per outlet through the date, and the
   * income/expense sums per outlet and month from the earliest year start
   * (each outlet's own year start applied here). Both filter on the scope's
   * ids; each outlet keeps only rows in its own currency.
   */
  private async read(
    ids: string[],
    asOf: string,
    yearStartOf: Map<string, string>,
    currencyOf: Map<string, string>,
  ): Promise<HqBsSumRow[]> {
    const earliest = [...yearStartOf.values()].sort()[0];
    const run = limitConcurrency(dbFanoutLimit());
    const [all, months] = await TenantContext.runCrossTenant(() =>
      Promise.all([
        run(() => this.prisma.$queryRaw<RawSum[]>(allSumsSql(ids, asOf))),
        run(() =>
          this.prisma.$queryRaw<RawSum[]>(yearSumsSql(ids, earliest, asOf)),
        ),
      ]),
    );
    const own = (r: RawSum) => currencyOf.get(r.business_id) === r.currency;
    const inYear = (r: RawSum) =>
      monthKey(r.month) >= (yearStartOf.get(r.business_id) ?? '9999');
    return [
      ...all.filter(own).map((r) => sumRow(r, 'all')),
      ...months
        .filter((r) => own(r) && inYear(r))
        .map((r) => sumRow(r, 'year')),
    ];
  }

  /** One tenant audit row per outlet in the export (never the rows). */
  async recordExport(
    report: HqBalanceSheetDto,
    e: Omit<FinanceExportAudit, 'businessId' | 'kind' | 'from' | 'to'>,
  ): Promise<void> {
    const read = report.outlets.filter((o) => o.included);
    if (!read.length) return;
    const run = limitConcurrency(dbFanoutLimit());
    await TenantContext.runCrossTenant(() =>
      Promise.all(
        read.map((o) =>
          run(() =>
            recordExportAudit(this.prisma, {
              ...e,
              businessId: o.businessId,
              kind: 'hq_balance_sheet',
              from: null,
              to: report.asOf,
            }),
          ),
        ),
      ),
    );
  }
}

/** A journal sum row as read: in its entry currency (and month, for the year). */
type RawSum = Omit<HqBsSumRow, 'win'> & {
  currency: string;
  month?: Date | string;
};

/** Every head's sums per outlet through the date. */
const allSumsSql = (ids: string[], asOf: string) => Prisma.sql`
            SELECT s.business_id, s.currency, a.id, a.code, a.name, a.type, a.group_code,
                   s.debit, s.credit
              FROM (
                SELECT e.business_id, e.currency, l.account_id,
                       SUM(l.debit) AS debit, SUM(l.credit) AS credit
                  FROM journal_entries e
                  JOIN journal_lines l
                    ON l.entry_id = e.id AND l.business_id = e.business_id
                 WHERE e.business_id = ANY(${ids}::text[])
                   AND e.entry_date <= ${asOf}::date
                 GROUP BY e.business_id, e.currency, l.account_id
              ) s
              JOIN ledger_accounts a
                ON a.id = s.account_id AND a.business_id = s.business_id
             WHERE a.business_id = ANY(${ids}::text[])`;

/** Income/expense sums per outlet and month from the earliest year start. */
const yearSumsSql = (
  ids: string[],
  earliest: string,
  asOf: string,
) => Prisma.sql`
            SELECT s.business_id, s.currency, s.month, a.id, a.code, a.name, a.type,
                   a.group_code, s.debit, s.credit
              FROM (
                SELECT e.business_id, e.currency, l.account_id,
                       date_trunc('month', e.entry_date)::date AS month,
                       SUM(l.debit) AS debit, SUM(l.credit) AS credit
                  FROM journal_entries e
                  JOIN journal_lines l
                    ON l.entry_id = e.id AND l.business_id = e.business_id
                 WHERE e.business_id = ANY(${ids}::text[])
                   AND e.entry_date BETWEEN ${earliest}::date AND ${asOf}::date
                 GROUP BY e.business_id, e.currency, l.account_id, month
              ) s
              JOIN ledger_accounts a
                ON a.id = s.account_id AND a.business_id = s.business_id
             WHERE a.business_id = ANY(${ids}::text[])
               AND a.type IN ('income', 'expense')`;

/** `YYYY-MM-DD` of a month column (a date string or a Date), '' without one. */
function monthKey(d: Date | string | undefined): string {
  if (typeof d === 'string') return d.slice(0, 10);
  return d ? d.toISOString().slice(0, 10) : '';
}

function sumRow(r: RawSum, win: HqBsSumRow['win']): HqBsSumRow {
  const { currency: _c, month: _m, ...rest } = r;
  void _c;
  void _m;
  return { ...rest, win };
}
