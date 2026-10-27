import { generateCsv } from 'src/lib/common/utils/csv.util';
import type {
  LedgerStatementResponseDto,
  ProfitAndLossResponseDto,
  TrialBalanceResponseDto,
} from './dto/ledger.dto';
import type { DayBookExportLine } from './ledger.service';
import type { BalanceSheetResponseDto } from './dto/books-rx45.dto';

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

const PNL_SECTION_LABEL: Record<string, string> = {
  revenue: 'Revenue',
  cost_of_sales: 'Cost of sales',
  other_income: 'Other income',
  expenses: 'Expenses',
};

/**
 * Sections in statement order (revenue, cost of sales, gross profit, other
 * income, expenses, net profit); with a comparison (RX-44) a second amount
 * column for the comparison period.
 */
export function profitAndLossCsv(pl: ProfitAndLossResponseDto): string {
  const cmp = pl.comparison;
  const money = (n: number | null | undefined) =>
    n === null || n === undefined ? '' : amt(n);
  const pct = (n: number | null) => (n === null ? '' : n.toFixed(1));
  const lines = [...pl.income, ...pl.expenses];
  const t = pl.totals;
  const total = (
    section: string,
    label: string,
    k: 'revenue' | 'costOfSales' | 'otherIncome' | 'expenses',
  ) => [
    section,
    '',
    label,
    pl.currency,
    amt(t[k]),
    ...(cmp ? [money(cmp[k])] : []),
  ];
  const block = (
    section: 'revenue' | 'cost_of_sales' | 'other_income' | 'expenses',
    k: 'revenue' | 'costOfSales' | 'otherIncome' | 'expenses',
  ) => {
    const rows = lines.filter((r) => r.section === section);
    if (rows.length === 0) return [];
    const label = PNL_SECTION_LABEL[section];
    return [
      ...rows.map((r) => [
        label,
        r.account.code,
        r.account.name,
        pl.currency,
        amt(r.amount),
        ...(cmp ? [money(r.comparison)] : []),
      ]),
      total(label, `Total ${label.toLowerCase()}`, k),
    ];
  };
  return generateCsv(
    [
      'Section',
      'Account code',
      'Account',
      'Currency',
      `Amount ${pl.from} to ${pl.to}`,
      ...(cmp ? [`Amount ${cmp.from} to ${cmp.to}`] : []),
    ],
    [
      ...block('revenue', 'revenue'),
      ...block('cost_of_sales', 'costOfSales'),
      [
        'Result',
        '',
        'Gross profit',
        pl.currency,
        amt(t.grossProfit),
        ...(cmp ? [amt(cmp.grossProfit)] : []),
      ],
      [
        'Result',
        '',
        'Gross margin %',
        pl.currency,
        pct(t.grossMarginPct),
        ...(cmp ? [pct(cmp.grossMarginPct)] : []),
      ],
      ...block('other_income', 'otherIncome'),
      ...block('expenses', 'expenses'),
      [
        'Result',
        '',
        `Net profit ${pl.from} to ${pl.to}`,
        pl.currency,
        amt(pl.netProfit),
        ...(cmp ? [amt(cmp.netProfit)] : []),
      ],
    ],
  );
}

const BS_SECTION: Record<string, string> = {
  assets: 'Assets',
  liabilities: 'Liabilities',
  equity: 'Equity',
};
const BS_COMPUTED: Record<string, string> = {
  current_year_profit: 'Current year profit',
  profit_brought_forward: 'Profit brought forward',
};

/**
 * RX-45: the balance sheet, one row per head (and the two computed profit
 * lines) by section and group, section totals, and the identity line; a
 * comparison column when one was asked for.
 */
export function balanceSheetCsv(bs: BalanceSheetResponseDto): string {
  const cmp = bs.compareAsOf !== null;
  const head = [
    'Section',
    'Group',
    'Account code',
    'Account',
    'Currency',
    `As of ${bs.asOf}`,
    ...(cmp ? [`As of ${bs.compareAsOf}`] : []),
  ];
  const rows: string[][] = [];
  for (const s of bs.sections) {
    for (const g of s.groups) {
      for (const l of g.lines) {
        rows.push([
          BS_SECTION[s.section],
          g.group,
          l.account?.code ?? '',
          l.account?.name ?? BS_COMPUTED[l.kind] ?? l.kind,
          bs.currency,
          amt(l.amount),
          ...(cmp ? [amt(l.comparison ?? 0)] : []),
        ]);
      }
    }
    rows.push([
      BS_SECTION[s.section],
      '',
      '',
      `Total ${BS_SECTION[s.section].toLowerCase()}`,
      bs.currency,
      amt(s.total),
      ...(cmp ? [amt(s.comparison ?? 0)] : []),
    ]);
  }
  rows.push([
    '',
    '',
    '',
    'Liabilities and equity',
    bs.currency,
    amt(bs.totals.liabilitiesAndEquity),
    ...(cmp ? [amt(bs.comparisonTotals?.liabilitiesAndEquity ?? 0)] : []),
  ]);
  return generateCsv(head, rows);
}
