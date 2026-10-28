import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma';
import { PayablesService } from 'src/modules/purchase-order';
import { ReceivablesService } from 'src/modules/receivables';
import { paisa, dec, type Dec } from './journal-math';
import {
  balanceSheetLines,
  bsTotals,
  financialYearStart,
  groupBalanceSheet,
  type BsGrouped,
  type BsSumRow,
  type BsTotals,
} from './balance-sheet';
import {
  booksBusiness,
  type BooksBusiness,
  partyControlBalance,
  pendingPostings,
  stockLedgerValueAsOf,
  accountBalanceAsOf,
} from './books-figures';
import { LedgerService } from './ledger.service';
import type {
  BalanceSheetCheckDto,
  BalanceSheetResponseDto,
  BalanceSheetTotalsDto,
} from './dto/books-rx45.dto';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const validKey = (k: string) =>
  DATE_KEY.test(k) &&
  new Date(`${k}T00:00:00Z`).toISOString().slice(0, 10) === k;
const num = (d: Dec) => paisa(d).toNumber();

export function totalsDto(t: BsTotals): BalanceSheetTotalsDto {
  return {
    assets: num(t.assets),
    liabilities: num(t.liabilities),
    equity: num(t.equity),
    liabilitiesAndEquity: num(t.liabilitiesAndEquity),
    balanced: t.balanced,
  };
}

/**
 * RX-45: an outlet's balance sheet as at a date from its journal (Finance ›
 * Books › Balance sheet), with an optional comparison date, and the control
 * accounts checked against their own screens: Stock in hand against the
 * stock ledger at WAC (any date), Sundry debtors' customer ledgers against
 * Receivables and Sundry creditors' supplier ledgers against Payables (as
 * at today: those screens are "now"). Arithmetic: `balance-sheet.ts`.
 */
@Injectable()
export class BalanceSheetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly receivables: ReceivablesService,
    private readonly payables: PayablesService,
  ) {}

  async balanceSheet(
    businessId: string,
    q: { asOf?: string; compareAsOf?: string; currency?: string },
  ): Promise<BalanceSheetResponseDto> {
    const biz = await booksBusiness(this.prisma, businessId);
    if (!biz) throw new NotFoundException('Business not found');
    const currency = q.currency ?? biz.currency;
    const asOf = q.asOf ?? biz.today;
    const compareAsOf = q.compareAsOf ?? null;
    assertDates(asOf, compareAsOf);
    const at = { biz, currency };
    const cur = await this.linesAt(at, asOf);
    const cmp = compareAsOf ? await this.linesAt(at, compareAsOf) : null;
    const grouped = groupBalanceSheet(cur.lines, cmp?.lines ?? null);
    const [lock, pending, checks] = await Promise.all([
      this.ledger.periodLock(businessId),
      pendingPostings(this.prisma, businessId),
      this.checks(businessId, currency, asOf, biz),
    ]);
    return {
      currency,
      asOf,
      compareAsOf,
      yearStart: cur.yearStart,
      sections: grouped.map(sectionDto),
      totals: totalsDto(bsTotals(cur.lines)),
      comparisonTotals: cmp ? totalsDto(bsTotals(cmp.lines)) : null,
      checks,
      pending: pending.pending + pending.failing,
      lockedThrough: lock.lockedThrough,
    };
  }

  /** One date's balance sheet lines and the year start its profit line uses. */
  private async linesAt(
    at: { biz: BooksBusiness; currency: string },
    day: string,
  ) {
    const { businessId } = at.biz;
    const currency = at.currency;
    const yearStart = financialYearStart(day, at.biz.fyStartMonth);
    const [toDate, thisYear] = await Promise.all([
      this.ledger.sums(businessId, currency, day),
      this.ledger.sums(businessId, currency, day, yearStart),
    ]);
    return { yearStart, lines: balanceSheetLines(toDate, thisYear) };
  }

  /** The control accounts against their own screens (business currency only). */
  private async checks(
    businessId: string,
    currency: string,
    asOf: string,
    biz: { currency: string; timeZone: string; today: string },
  ): Promise<BalanceSheetCheckDto[]> {
    if (currency !== biz.currency) return [];
    const out: BalanceSheetCheckDto[] = [];
    const [stockBooks, stockLedger] = await Promise.all([
      accountBalanceAsOf(this.prisma, {
        businessId,
        code: 'inventory',
        currency,
        dateKey: asOf,
      }),
      stockLedgerValueAsOf(this.prisma, businessId, asOf, biz.timeZone),
    ]);
    out.push(check('stock', stockBooks, stockLedger));
    if (asOf >= biz.today) {
      const [debtors, creditors, rec, pay] = await Promise.all([
        partyControlBalance(
          this.prisma,
          businessId,
          'debtors',
          'customer',
          currency,
          asOf,
        ),
        partyControlBalance(
          this.prisma,
          businessId,
          'creditors',
          'supplier',
          currency,
          asOf,
        ),
        this.receivables.list(businessId, { limit: 1, offset: 0 }),
        this.payables.list(businessId, { limit: 1, offset: 0 }),
      ]);
      out.push(
        check('debtors', debtors, dec(rec.totals[0]?.balance ?? 0)),
        // A credit balance on Creditors is what is owed: shown positive.
        check(
          'creditors',
          creditors.negated(),
          dec(pay.totals[0]?.balance ?? 0),
        ),
      );
    }
    return out;
  }
}

function check(
  key: BalanceSheetCheckDto['key'],
  books: Dec,
  source: Dec,
): BalanceSheetCheckDto {
  return {
    key,
    books: num(books),
    source: num(source),
    matches: paisa(books).equals(paisa(source)),
  };
}

function assertDates(asOf: string, compareAsOf: string | null): void {
  const bad = [asOf, compareAsOf].some((k) => k !== null && !validKey(k));
  if (!bad) return;
  throw new BadRequestException({
    code: 'LEDGER_RANGE_INVALID',
    message: 'Pick a valid date as YYYY-MM-DD.',
    details: { asOf, compareAsOf },
  });
}

const optNum = (d: Dec | null) => (d === null ? null : num(d));

type Grouped = BsGrouped<BsSumRow>;
type GroupedLine = Grouped['groups'][number]['lines'][number];

function sectionDto(s: Grouped) {
  return {
    section: s.section,
    total: num(s.total),
    comparison: optNum(s.comparison),
    groups: s.groups.map((g) => ({
      group: g.group,
      total: num(g.total),
      comparison: optNum(g.comparison),
      lines: g.lines.map(lineDto),
    })),
  };
}

function lineDto(l: GroupedLine) {
  return {
    kind: l.kind,
    account: l.account
      ? {
          id: l.account.id,
          code: l.account.code,
          name: l.account.name,
          type: l.account.type,
          group: l.account.group_code,
        }
      : null,
    amount: num(l.amount),
    comparison: optNum(l.comparison),
  };
}
