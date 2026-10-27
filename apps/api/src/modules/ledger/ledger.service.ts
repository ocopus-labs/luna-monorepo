import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  FINANCE_EXPORT_MAX_ROWS,
  type AccountingDocType,
} from '@ocopus/domain';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import {
  recordExportAudit,
  type FinanceExportAudit,
} from 'src/lib/common/utils/export-audit.util';
import { PrismaService } from 'src/modules/prisma';
import { dec, paisa, ZERO, type Dec } from './journal-math';
import {
  comparisonRange,
  pnlStatement,
  type PnlCompareMode,
  type PnlStatementLine,
  type PnlTotals,
} from './profit-and-loss';
import type {
  JournalEntryDto,
  LedgerAccountDto,
  LedgerAccountListResponseDto,
  LedgerDayBookResponseDto,
  LedgerDocumentRefDto,
  LedgerOverviewResponseDto,
  LedgerStatementResponseDto,
  PeriodLockHistoryResponseDto,
  PeriodLockResponseDto,
  ProfitAndLossResponseDto,
  ProfitAndLossRowDto,
  ProfitAndLossTotalsDto,
  TrialBalanceResponseDto,
} from './dto/ledger.dto';

/** Lines a statement returns at most (narrow the range for more). */
export const LEDGER_STATEMENT_MAX_LINES = 2000;
const DAY_BOOK_DEFAULT = 50;

const num = (d: Dec) => paisa(d).toNumber();
const keyOf = (d: Date) => d.toISOString().slice(0, 10);
const dateOf = (key: string) => new Date(`${key}T00:00:00.000Z`);

function validKey(key: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const d = dateOf(key);
  return !Number.isNaN(d.getTime()) && keyOf(d) === key;
}

function rangeInvalid(details: Record<string, unknown> = {}) {
  return new BadRequestException({
    code: 'LEDGER_RANGE_INVALID',
    message: 'Pick a valid date range: from on or before to, as YYYY-MM-DD.',
    details,
  });
}

interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: string;
  group_code: string;
}

/** The projection unit an entry belongs to (`order:<id>`), as a link target. */
export function documentRef(unitKey: string): LedgerDocumentRefDto | null {
  const i = unitKey.indexOf(':');
  if (i <= 0 || i === unitKey.length - 1) return null;
  const kind = unitKey.slice(0, i);
  return kind === 'none' ? null : { kind, id: unitKey.slice(i + 1) };
}

/** Period-lock changes the history returns at most (newest first). */
export const PERIOD_LOCK_HISTORY_MAX = 50;

/** One day-book line for the CSV export (entry fields repeated per line). */
export interface DayBookExportLine {
  entryId: string;
  entryDate: string;
  documentDate: string;
  kind: string;
  sourceType: string;
  narration: string;
  accountCode: string;
  accountName: string;
  partyType: string | null;
  debit: number;
  credit: number;
}

function exportTooLarge(rows: number) {
  return new PayloadTooLargeException({
    code: 'EXPORT_TOO_LARGE',
    message: `This export has more than the ${FINANCE_EXPORT_MAX_ROWS} lines one file can hold. Narrow the range.`,
    details: { limit: FINANCE_EXPORT_MAX_ROWS, rows },
  });
}

/** RX-44: a period's P&L section totals on the wire (numbers, as RX-30). */
export function pnlTotalsDto(
  t: PnlTotals,
  r: { from: string; to: string },
): ProfitAndLossTotalsDto {
  return {
    from: r.from,
    to: r.to,
    revenue: num(t.revenue),
    costOfSales: num(t.costOfSales),
    grossProfit: num(t.grossProfit),
    grossMarginPct: t.grossMarginPct,
    otherIncome: num(t.otherIncome),
    expenses: num(t.expenses),
    totalIncome: num(t.totalIncome),
    totalExpenses: num(t.totalExpenses),
    netProfit: num(t.netProfit),
  };
}

const accountDto = (a: AccountRow): LedgerAccountDto => ({
  id: a.id,
  code: a.code,
  name: a.name,
  type: a.type,
  group: a.group_code,
});

/**
 * RX-28: reads over the journal (day book, ledger statement, trial balance,
 * profit and loss) and the period lock. Every statement is scoped by
 * `business_id` on each table it touches; money comes back per currency
 * (never summed across currencies) on the business calendar (entry dates
 * are already business-calendar dates). The screens are RX-30.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  private async context(businessId: string, currency?: string) {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { currency: true, timezone: true },
    });
    if (!b) throw new NotFoundException('Business not found');
    const tz = isValidTimeZone(b.timezone) ? b.timezone : 'UTC';
    return { currency: currency ?? b.currency ?? 'INR', timeZone: tz };
  }

  private range(from: string, to: string) {
    if (!validKey(from) || !validKey(to) || from > to)
      throw rangeInvalid({ from, to });
    return { from: dateOf(from), to: dateOf(to) };
  }

  async accounts(businessId: string): Promise<LedgerAccountListResponseDto> {
    const rows = await this.prisma.ledgerAccount.findMany({
      where: { businessId },
      orderBy: [{ type: 'asc' }, { code: 'asc' }],
      select: { id: true, code: true, name: true, type: true, group: true },
    });
    return {
      accounts: rows.map((a) => ({ ...a })),
    };
  }

  async dayBook(
    businessId: string,
    q: {
      from: string;
      to: string;
      currency?: string;
      sourceType?: AccountingDocType;
      limit?: number;
      cursor?: string;
    },
  ): Promise<LedgerDayBookResponseDto> {
    const ctx = await this.context(businessId, q.currency);
    const r = this.range(q.from, q.to);
    const limit = Math.min(200, Math.max(1, q.limit ?? DAY_BOOK_DEFAULT));
    let after: { date: string; created: string; id: string } | null = null;
    if (q.cursor) {
      const [date, created, id] = Buffer.from(q.cursor, 'base64url')
        .toString('utf8')
        .split('|');
      if (
        !date ||
        !created ||
        !id ||
        !validKey(date) ||
        Number.isNaN(Date.parse(created))
      ) {
        throw rangeInvalid({ cursor: 'invalid' });
      }
      after = { date, created, id };
    }
    const entries = await this.prisma.journalEntry.findMany({
      where: {
        businessId,
        currency: ctx.currency,
        entryDate: { gte: r.from, lte: r.to },
        ...(q.sourceType && { sourceType: q.sourceType }),
        ...(after && {
          OR: [
            { entryDate: { gt: dateOf(after.date) } },
            {
              entryDate: dateOf(after.date),
              createdAt: { gt: new Date(after.created) },
            },
            {
              entryDate: dateOf(after.date),
              createdAt: new Date(after.created),
              id: { gt: after.id },
            },
          ],
        }),
      },
      orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      select: {
        id: true,
        entryDate: true,
        documentDate: true,
        kind: true,
        sourceType: true,
        sourceId: true,
        currency: true,
        narration: true,
        reversesEntryId: true,
        unitKey: true,
        createdAt: true,
        lines: {
          where: { businessId },
          orderBy: { lineNo: 'asc' },
          select: {
            accountId: true,
            debit: true,
            credit: true,
            partyType: true,
            partyId: true,
            account: { select: { code: true, name: true } },
          },
        },
      },
    });
    const page = entries.slice(0, limit);
    const last = page[page.length - 1];
    return {
      currency: ctx.currency,
      entries: page.map((e): JournalEntryDto => ({
        id: e.id,
        entryDate: keyOf(e.entryDate),
        documentDate: keyOf(e.documentDate),
        kind: e.kind,
        sourceType: e.sourceType,
        sourceId: e.sourceId,
        currency: e.currency,
        narration: e.narration,
        reversesEntryId: e.reversesEntryId,
        document: documentRef(e.unitKey),
        lines: e.lines.map((l) => ({
          accountId: l.accountId,
          accountCode: l.account.code,
          accountName: l.account.name,
          debit: num(dec(l.debit)),
          credit: num(dec(l.credit)),
          partyType: l.partyType,
          partyId: l.partyId,
        })),
      })),
      nextCursor:
        entries.length > limit && last
          ? Buffer.from(
              `${keyOf(last.entryDate)}|${last.createdAt.toISOString()}|${last.id}`,
            ).toString('base64url')
          : null,
    };
  }

  async statement(
    businessId: string,
    accountId: string,
    q: {
      from: string;
      to: string;
      currency?: string;
      partyType?: 'customer' | 'supplier';
      partyId?: string;
    },
  ): Promise<LedgerStatementResponseDto> {
    const ctx = await this.context(businessId, q.currency);
    this.range(q.from, q.to);
    const account = await this.prisma.ledgerAccount.findFirst({
      where: { id: accountId, businessId },
      select: { id: true, code: true, name: true, type: true, group: true },
    });
    if (!account) {
      throw new NotFoundException({
        code: 'LEDGER_ACCOUNT_NOT_FOUND',
        message: 'This ledger account was not found.',
      });
    }
    const party = q.partyType
      ? Prisma.sql`AND l.party_type = ${q.partyType} ${
          q.partyId
            ? Prisma.sql`AND l.party_id = ${q.partyId}`
            : Prisma.sql`AND l.party_id IS NULL`
        }`
      : Prisma.empty;
    const [opening] = await this.prisma.$queryRaw<
      Array<{ bal: unknown }>
    >(Prisma.sql`
      SELECT COALESCE(SUM(l.debit - l.credit), 0) AS bal
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${businessId}
      WHERE l.business_id = ${businessId} AND l.account_id = ${account.id}
        AND e.currency = ${ctx.currency} AND e.entry_date < ${q.from}::date ${party}`);
    const rows = await this.prisma.$queryRaw<
      Array<{
        entry_id: string;
        entry_date: Date;
        narration: string;
        source_type: string;
        source_id: string;
        unit_key: string;
        debit: unknown;
        credit: unknown;
        party_type: string | null;
        party_id: string | null;
      }>
    >(Prisma.sql`
      SELECT e.id AS entry_id, e.entry_date, e.narration, e.source_type, e.source_id,
             e.unit_key, l.debit, l.credit, l.party_type, l.party_id
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${businessId}
      WHERE l.business_id = ${businessId} AND l.account_id = ${account.id}
        AND e.currency = ${ctx.currency}
        AND e.entry_date BETWEEN ${q.from}::date AND ${q.to}::date ${party}
      ORDER BY e.entry_date, e.created_at, e.id, l.line_no
      LIMIT ${LEDGER_STATEMENT_MAX_LINES + 1}`);
    let bal = dec(opening?.bal ?? 0);
    const openingBal = bal;
    const lines = rows.slice(0, LEDGER_STATEMENT_MAX_LINES).map((x) => {
      bal = bal.plus(dec(x.debit)).minus(dec(x.credit));
      return {
        entryId: x.entry_id,
        entryDate: keyOf(x.entry_date),
        narration: x.narration,
        sourceType: x.source_type,
        sourceId: x.source_id,
        document: documentRef(x.unit_key),
        debit: num(dec(x.debit)),
        credit: num(dec(x.credit)),
        partyType: x.party_type,
        partyId: x.party_id,
        balance: num(bal),
      };
    });
    return {
      account: { ...account },
      currency: ctx.currency,
      from: q.from,
      to: q.to,
      opening: num(openingBal),
      closing: num(bal),
      lines,
      truncated: rows.length > LEDGER_STATEMENT_MAX_LINES,
    };
  }

  /** Per-account sums in a window of books dates, one currency. */
  async sums(
    businessId: string,
    currency: string,
    to: string,
    from?: string,
  ): Promise<Array<AccountRow & { debit: Dec; credit: Dec }>> {
    const rows = await this.prisma.$queryRaw<
      Array<AccountRow & { debit: unknown; credit: unknown }>
    >(Prisma.sql`
      SELECT a.id, a.code, a.name, a.type, a.group_code,
             SUM(l.debit) AS debit, SUM(l.credit) AS credit
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${businessId}
      JOIN ledger_accounts a ON a.id = l.account_id AND a.business_id = ${businessId}
      WHERE l.business_id = ${businessId} AND e.currency = ${currency}
        AND e.entry_date <= ${to}::date
        ${from ? Prisma.sql`AND e.entry_date >= ${from}::date` : Prisma.empty}
      GROUP BY a.id, a.code, a.name, a.type, a.group_code
      ORDER BY a.type, a.code`);
    return rows.map((r) => ({
      ...r,
      debit: dec(r.debit),
      credit: dec(r.credit),
    }));
  }

  async trialBalance(
    businessId: string,
    q: { asOf?: string; currency?: string },
  ): Promise<TrialBalanceResponseDto> {
    const ctx = await this.context(businessId, q.currency);
    const asOf = q.asOf ?? formatDateOnlyInTz(new Date(), ctx.timeZone);
    if (!validKey(asOf)) throw rangeInvalid({ asOf });
    const rows = await this.sums(businessId, ctx.currency, asOf);
    let totalDebit = ZERO();
    let totalCredit = ZERO();
    const out = rows
      .map((r) => {
        const net = r.debit.minus(r.credit);
        const closingDebit = net.isPositive() ? net : ZERO();
        const closingCredit = net.isNegative() ? net.negated() : ZERO();
        totalDebit = totalDebit.plus(closingDebit);
        totalCredit = totalCredit.plus(closingCredit);
        return {
          account: accountDto(r),
          debit: num(r.debit),
          credit: num(r.credit),
          closingDebit: num(closingDebit),
          closingCredit: num(closingCredit),
        };
      })
      .filter((r) => r.debit !== 0 || r.credit !== 0);
    return {
      currency: ctx.currency,
      asOf,
      rows: out,
      totalDebit: num(totalDebit),
      totalCredit: num(totalCredit),
      balanced: paisa(totalDebit).equals(paisa(totalCredit)),
    };
  }

  /**
   * Profit and loss for a period (RX-30), with the RX-44 sections (revenue,
   * cost of sales, gross profit and margin) and, with `compare`, the same
   * heads in the previous period or the same dates last year. The figures
   * come from `pnlStatement` (`profit-and-loss.ts`), which HQ's consolidated
   * P&L uses for each outlet column too.
   */
  async profitAndLoss(
    businessId: string,
    q: {
      from: string;
      to: string;
      currency?: string;
      compare?: PnlCompareMode;
    },
  ): Promise<ProfitAndLossResponseDto> {
    const ctx = await this.context(businessId, q.currency);
    this.range(q.from, q.to);
    const cmp = q.compare ? comparisonRange(q.from, q.to, q.compare) : null;
    const rows = await this.sums(businessId, ctx.currency, q.to, q.from);
    const before = cmp
      ? await this.sums(businessId, ctx.currency, cmp.to, cmp.from)
      : null;
    const lock = await this.periodLock(businessId);
    const st = pnlStatement(rows, before);
    const line = (l: PnlStatementLine<AccountRow>): ProfitAndLossRowDto => ({
      account: accountDto(l.account),
      section: l.section,
      amount: num(l.amount),
      comparison: l.comparison === null ? null : num(l.comparison),
    });
    return {
      currency: ctx.currency,
      from: q.from,
      to: q.to,
      income: st.lines.filter((l) => l.account.type === 'income').map(line),
      expenses: st.lines.filter((l) => l.account.type === 'expense').map(line),
      totalIncome: num(st.totals.totalIncome),
      totalExpenses: num(st.totals.totalExpenses),
      netProfit: num(st.totals.netProfit),
      totals: pnlTotalsDto(st.totals, q),
      compare: q.compare ?? null,
      comparison:
        cmp && st.comparison ? pnlTotalsDto(st.comparison, cmp) : null,
      lockedThrough: lock.lockedThrough,
    };
  }

  /**
   * What the books hold (RX-30): the currencies with entries (business
   * currency first, each with its own date span; never summed together),
   * today on the business calendar and the period lock.
   */
  async overview(businessId: string): Promise<LedgerOverviewResponseDto> {
    const ctx = await this.context(businessId);
    const rows = await this.prisma.$queryRaw<
      Array<{ currency: string; entries: bigint; first: Date; last: Date }>
    >(Prisma.sql`
      SELECT e.currency, COUNT(*) AS entries,
             MIN(e.entry_date) AS first, MAX(e.entry_date) AS last
      FROM journal_entries e
      WHERE e.business_id = ${businessId}
      GROUP BY e.currency`);
    const lock = await this.periodLock(businessId);
    const currencies = rows
      .map((r) => ({
        currency: r.currency,
        entries: Number(r.entries),
        firstEntryDate: keyOf(r.first),
        lastEntryDate: keyOf(r.last),
      }))
      .sort((a, b) =>
        a.currency === ctx.currency
          ? -1
          : b.currency === ctx.currency
            ? 1
            : a.currency.localeCompare(b.currency),
      );
    return {
      currency: ctx.currency,
      today: formatDateOnlyInTz(new Date(), ctx.timeZone),
      currencies,
      lockedThrough: lock.lockedThrough,
    };
  }

  /**
   * Every change of the period lock, newest first, from the audit log
   * (`ledger.period_locked`, written in the same transaction as the lock).
   */
  async periodLockHistory(
    businessId: string,
  ): Promise<PeriodLockHistoryResponseDto> {
    const rows = await this.prisma.auditLog.findMany({
      where: {
        businessId,
        resource: 'ledger',
        resourceId: businessId,
        action: 'ledger.period_locked',
      },
      orderBy: { createdAt: 'desc' },
      take: PERIOD_LOCK_HISTORY_MAX,
      select: {
        id: true,
        createdAt: true,
        details: true,
        user: { select: { name: true } },
      },
    });
    const key = (v: unknown) =>
      typeof v === 'string' && validKey(v) ? v : null;
    return {
      changes: rows.map((r) => {
        const d = (
          r.details && typeof r.details === 'object' ? r.details : {}
        ) as Record<string, unknown>;
        return {
          id: r.id,
          at: r.createdAt.toISOString(),
          lockedThrough: key(d.lockedThrough),
          previous: key(d.previous),
          byName: r.user?.name ?? null,
        };
      }),
    };
  }

  /**
   * Every day-book line in a range for the CSV (RX-30), one currency,
   * optionally one document type. 413 `EXPORT_TOO_LARGE` past the export
   * row limit, never a silent cap.
   */
  async dayBookExport(
    businessId: string,
    q: {
      from: string;
      to: string;
      currency?: string;
      sourceType?: AccountingDocType;
    },
  ): Promise<{ currency: string; lines: DayBookExportLine[] }> {
    const ctx = await this.context(businessId, q.currency);
    this.range(q.from, q.to);
    const rows = await this.prisma.$queryRaw<
      Array<{
        entry_id: string;
        entry_date: Date;
        document_date: Date;
        kind: string;
        source_type: string;
        narration: string;
        code: string;
        name: string;
        party_type: string | null;
        debit: unknown;
        credit: unknown;
      }>
    >(Prisma.sql`
      SELECT e.id AS entry_id, e.entry_date, e.document_date, e.kind, e.source_type,
             e.narration, a.code, a.name, l.party_type, l.debit, l.credit
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${businessId}
      JOIN ledger_accounts a ON a.id = l.account_id AND a.business_id = ${businessId}
      WHERE l.business_id = ${businessId} AND e.currency = ${ctx.currency}
        AND e.entry_date BETWEEN ${q.from}::date AND ${q.to}::date
        ${q.sourceType ? Prisma.sql`AND e.source_type = ${q.sourceType}` : Prisma.empty}
      ORDER BY e.entry_date, e.created_at, e.id, l.line_no
      LIMIT ${FINANCE_EXPORT_MAX_ROWS + 1}`);
    if (rows.length > FINANCE_EXPORT_MAX_ROWS)
      throw exportTooLarge(rows.length);
    return {
      currency: ctx.currency,
      lines: rows.map((x) => ({
        entryId: x.entry_id,
        entryDate: keyOf(x.entry_date),
        documentDate: keyOf(x.document_date),
        kind: x.kind,
        sourceType: x.source_type,
        narration: x.narration,
        accountCode: x.code,
        accountName: x.name,
        partyType: x.party_type,
        debit: num(dec(x.debit)),
        credit: num(dec(x.credit)),
      })),
    };
  }

  /** Who exported which books report for which range (never the rows, BE-FIN-30). */
  recordExport(e: FinanceExportAudit): Promise<void> {
    return recordExportAudit(this.prisma, e);
  }

  /** A whole statement for the CSV: 413 when the line cap would cut it. */
  async statementExport(
    businessId: string,
    accountId: string,
    q: Parameters<LedgerService['statement']>[2],
  ): Promise<LedgerStatementResponseDto> {
    const st = await this.statement(businessId, accountId, q);
    if (st.truncated) throw exportTooLarge(LEDGER_STATEMENT_MAX_LINES + 1);
    return st;
  }

  async periodLock(businessId: string): Promise<PeriodLockResponseDto> {
    const lock = await this.prisma.ledgerPeriodLock.findUnique({
      where: { businessId },
      select: { lockedThrough: true, updatedAt: true },
    });
    return {
      lockedThrough: lock ? keyOf(lock.lockedThrough) : null,
      updatedAt: lock ? lock.updatedAt.toISOString() : null,
    };
  }

  /**
   * Close the books through a day (owner / accountant). Not in the future;
   * moving it forward only (RX-45: back = the owner's reopen, 409
   * PERIOD_REOPEN_REQUIRED here). Postings for documents in a closed period
   * land on the first open day (the projector).
   */
  async setPeriodLock(
    businessId: string,
    lockedThrough: string,
    actor: { userId: string; ipAddress?: string; userAgent?: string },
  ): Promise<PeriodLockResponseDto> {
    const ctx = await this.context(businessId);
    const today = formatDateOnlyInTz(new Date(), ctx.timeZone);
    if (!validKey(lockedThrough) || lockedThrough >= today) {
      throw new BadRequestException({
        code: 'PERIOD_LOCK_INVALID',
        message: 'The books can be closed through yesterday at the latest.',
        details: { lockedThrough, latest: today },
      });
    }
    await this.prisma.$transaction(async (tx) => {
      // RX-45: the month-close lock (writes that checked the lock hold its
      // shared side).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ledger-close:${businessId}`}))`;
      const before = await tx.ledgerPeriodLock.findUnique({
        where: { businessId },
        select: { lockedThrough: true },
      });
      // RX-45 hard lock: a closed day reopens only through the owner's
      // reopen with a reason (the table's trigger refuses it too).
      if (before && lockedThrough < keyOf(before.lockedThrough)) {
        throw new ConflictException({
          code: 'PERIOD_REOPEN_REQUIRED',
          message:
            'A closed month can only be reopened by the owner, with a reason.',
          details: { lockedThrough: keyOf(before.lockedThrough) },
        });
      }
      await tx.ledgerPeriodLock.upsert({
        where: { businessId },
        create: {
          businessId,
          lockedThrough: dateOf(lockedThrough),
          lockedBy: actor.userId,
        },
        update: {
          lockedThrough: dateOf(lockedThrough),
          lockedBy: actor.userId,
        },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'ledger.period_locked',
          resource: 'ledger',
          resourceId: businessId,
          details: {
            lockedThrough,
            previous: before ? keyOf(before.lockedThrough) : null,
          },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
    });
    return this.periodLock(businessId);
  }
}
