import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { PrismaService } from 'src/modules/prisma';
import { dec, paisa, ZERO, type Dec } from './journal-math';
import type {
  JournalEntryDto,
  LedgerAccountDto,
  LedgerAccountListResponseDto,
  LedgerDayBookResponseDto,
  LedgerStatementResponseDto,
  PeriodLockResponseDto,
  ProfitAndLossResponseDto,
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
        debit: unknown;
        credit: unknown;
        party_type: string | null;
        party_id: string | null;
      }>
    >(Prisma.sql`
      SELECT e.id AS entry_id, e.entry_date, e.narration, e.source_type, e.source_id,
             l.debit, l.credit, l.party_type, l.party_id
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
  private async sums(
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

  async profitAndLoss(
    businessId: string,
    q: { from: string; to: string; currency?: string },
  ): Promise<ProfitAndLossResponseDto> {
    const ctx = await this.context(businessId, q.currency);
    this.range(q.from, q.to);
    const rows = await this.sums(businessId, ctx.currency, q.to, q.from);
    let totalIncome = ZERO();
    let totalExpenses = ZERO();
    const income: ProfitAndLossResponseDto['income'] = [];
    const expenses: ProfitAndLossResponseDto['expenses'] = [];
    for (const row of rows) {
      if (row.type === 'income') {
        const amount = row.credit.minus(row.debit);
        totalIncome = totalIncome.plus(amount);
        income.push({ account: accountDto(row), amount: num(amount) });
      } else if (row.type === 'expense') {
        const amount = row.debit.minus(row.credit);
        totalExpenses = totalExpenses.plus(amount);
        expenses.push({ account: accountDto(row), amount: num(amount) });
      }
    }
    return {
      currency: ctx.currency,
      from: q.from,
      to: q.to,
      income,
      expenses,
      totalIncome: num(totalIncome),
      totalExpenses: num(totalExpenses),
      netProfit: num(totalIncome.minus(totalExpenses)),
    };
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
   * moving it back reopens those days (audited). Postings for documents in
   * a closed period land on the first open day (the projector).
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
      const before = await tx.ledgerPeriodLock.findUnique({
        where: { businessId },
        select: { lockedThrough: true },
      });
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
