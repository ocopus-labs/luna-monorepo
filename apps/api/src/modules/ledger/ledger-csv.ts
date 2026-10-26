import { generateCsv } from 'src/lib/common/utils/csv.util';
import type {
  LedgerStatementResponseDto,
  ProfitAndLossResponseDto,
  TrialBalanceResponseDto,
} from './dto/ledger.dto';
import type { DayBookExportLine } from './ledger.service';

/**
 * RX-30: the books reports as CSV, from the same server figures the screens
 * show (never recomputed). Amounts are plain numbers with two decimals so a
 * spreadsheet keeps them numeric; every file is one currency, named in a
 * column. Account names are the chart's; narrations carry document numbers
 * only (no contact details, RX-28).
 */

const amt = (n: number) => n.toFixed(2);

export function dayBookCsv(
  currency: string,
  lines: readonly DayBookExportLine[],
): string {
  return generateCsv(
    [
      'Date',
      'Document date',
      'Entry',
      'Kind',
      'Document type',
      'Narration',
      'Account code',
      'Account',
      'Party',
      'Currency',
      'Debit',
      'Credit',
    ],
    lines.map((l) => [
      l.entryDate,
      l.documentDate,
      l.entryId,
      l.kind,
      l.sourceType,
      l.narration,
      l.accountCode,
      l.accountName,
      l.partyType ?? '',
      currency,
      amt(l.debit),
      amt(l.credit),
    ]),
  );
}

/** Opening balance, every line with its running balance, closing balance (debit positive). */
export function statementCsv(st: LedgerStatementResponseDto): string {
  return generateCsv(
    [
      'Date',
      'Narration',
      'Document type',
      'Party',
      'Currency',
      'Debit',
      'Credit',
      'Balance',
    ],
    [
      [
        st.from,
        'Opening balance',
        '',
        '',
        st.currency,
        '',
        '',
        amt(st.opening),
      ],
      ...st.lines.map((l) => [
        l.entryDate,
        l.narration,
        l.sourceType,
        l.partyType ?? '',
        st.currency,
        amt(l.debit),
        amt(l.credit),
        amt(l.balance),
      ]),
      [st.to, 'Closing balance', '', '', st.currency, '', '', amt(st.closing)],
    ],
  );
}

export function trialBalanceCsv(tb: TrialBalanceResponseDto): string {
  return generateCsv(
    [
      'Account code',
      'Account',
      'Type',
      'Group',
      'Currency',
      'Total debit',
      'Total credit',
      'Closing debit',
      'Closing credit',
    ],
    [
      ...tb.rows.map((r) => [
        r.account.code,
        r.account.name,
        r.account.type,
        r.account.group,
        tb.currency,
        amt(r.debit),
        amt(r.credit),
        amt(r.closingDebit),
        amt(r.closingCredit),
      ]),
      [
        '',
        `Total as of ${tb.asOf}`,
        '',
        '',
        tb.currency,
        '',
        '',
        amt(tb.totalDebit),
        amt(tb.totalCredit),
      ],
    ],
  );
}

export function profitAndLossCsv(pl: ProfitAndLossResponseDto): string {
  const row = (
    section: string,
    r: ProfitAndLossResponseDto['income'][number],
  ) => [section, r.account.code, r.account.name, pl.currency, amt(r.amount)];
  return generateCsv(
    ['Section', 'Account code', 'Account', 'Currency', 'Amount'],
    [
      ...pl.income.map((r) => row('Income', r)),
      ['Income', '', 'Total income', pl.currency, amt(pl.totalIncome)],
      ...pl.expenses.map((r) => row('Expenses', r)),
      ['Expenses', '', 'Total expenses', pl.currency, amt(pl.totalExpenses)],
      [
        'Result',
        '',
        `Net profit ${pl.from} to ${pl.to}`,
        pl.currency,
        amt(pl.netProfit),
      ],
    ],
  );
}
