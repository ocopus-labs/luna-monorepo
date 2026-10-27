import { unwrap, type Schema } from '@ocopus/contract';
import type { AccountingDocType } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import { addDays, isDateKey, monthEnd, monthStart, spanDays } from './period';
import { financialYearStart } from './tax';

/**
 * RX-30: Finance › Books over the RX-28 ledger API (day book, account
 * statements, trial balance, profit and loss, period lock). Every figure is
 * the server's, in one currency per request; the screens never sum money
 * across currencies or recompute a balance.
 */

export type LedgerOverview = Schema<'LedgerOverviewResponseDto'>;
export type LedgerCurrencySpan = Schema<'LedgerCurrencySpanDto'>;
export type LedgerAccount = Schema<'LedgerAccountDto'>;
export type JournalEntry = Schema<'JournalEntryDto'>;
export type JournalLine = Schema<'JournalLineDto'>;
export type LedgerDocumentRef = Schema<'LedgerDocumentRefDto'>;
export type LedgerDayBook = Schema<'LedgerDayBookResponseDto'>;
export type LedgerStatement = Schema<'LedgerStatementResponseDto'>;
export type LedgerStatementLine = Schema<'LedgerStatementLineDto'>;
export type TrialBalance = Schema<'TrialBalanceResponseDto'>;
export type TrialBalanceRow = Schema<'TrialBalanceRowDto'>;
export type ProfitAndLoss = Schema<'ProfitAndLossResponseDto'>;
export type ProfitAndLossRow = Schema<'ProfitAndLossRowDto'>;
export type ProfitAndLossTotals = Schema<'ProfitAndLossTotalsDto'>;
/** RX-44: what a P&L is compared with. */
export type PnlCompare = 'previous' | 'last_year';
export const PNL_COMPARE_MODES: readonly PnlCompare[] = ['previous', 'last_year'];

/** A URL `compare` value, or none. */
export function pnlCompareFrom(v: string | null | undefined): PnlCompare | null {
  return (PNL_COMPARE_MODES as readonly string[]).includes(v ?? '') ? (v as PnlCompare) : null;
}

/** The P&L's range and, optionally, its comparison (RX-44). */
export interface ProfitAndLossFilters extends BooksRange {
  readonly compare?: PnlCompare | null;
}
export type PeriodLock = Schema<'PeriodLockResponseDto'>;
export type PeriodLockChange = Schema<'PeriodLockChangeDto'>;

export interface BooksRange {
  readonly from: string;
  readonly to: string;
  readonly currency: string;
}

export interface DayBookFilters extends BooksRange {
  readonly sourceType?: AccountingDocType | null;
}

/** A statement narrowed to one party (`walk_in` = customer lines without an id). */
export type StatementParty =
  { readonly kind: 'customer'; readonly id: string } | { readonly kind: 'walk_in' } | null;

export interface StatementFilters extends BooksRange {
  readonly party?: StatementParty;
}

const root = (businessId: string) => ['biz', businessId, 'finance', 'books'] as const;

export const booksKeys = {
  all: (businessId: string) => root(businessId),
  overview: (businessId: string) => [...root(businessId), 'overview'] as const,
  accounts: (businessId: string) => [...root(businessId), 'accounts'] as const,
  dayBook: (businessId: string, f: DayBookFilters) =>
    [...root(businessId), 'day-book', f.currency, f.from, f.to, f.sourceType ?? ''] as const,
  statement: (businessId: string, accountId: string, f: StatementFilters) =>
    [
      ...root(businessId),
      'statement',
      accountId,
      f.currency,
      f.from,
      f.to,
      partyKey(f.party ?? null),
    ] as const,
  trialBalance: (businessId: string, asOf: string, currency: string) =>
    [...root(businessId), 'trial-balance', currency, asOf] as const,
  profitAndLoss: (businessId: string, r: ProfitAndLossFilters) =>
    [...root(businessId), 'profit-and-loss', r.currency, r.from, r.to, r.compare ?? ''] as const,
  periodLockHistory: (businessId: string) =>
    [...root(businessId), 'period-lock', 'history'] as const,
  tallyExports: (businessId: string) => [...root(businessId), 'tally-exports'] as const,
} as const;

function partyKey(p: StatementParty): string {
  if (!p) return '';
  return p.kind === 'customer' ? `customer:${p.id}` : 'walk_in';
}

const path = (businessId: string) => ({ businessId });

function partyQuery(p: StatementParty | undefined) {
  if (!p) return {};
  return p.kind === 'customer'
    ? { partyType: 'customer' as const, partyId: p.id }
    : { partyType: 'customer' as const };
}

export async function fetchLedgerOverview(
  client: PolicyClient,
  businessId: string,
): Promise<LedgerOverview> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/ledger/overview', {
      params: { path: path(businessId) },
    }),
  );
}

export async function fetchLedgerAccounts(
  client: PolicyClient,
  businessId: string,
): Promise<LedgerAccount[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/ledger/accounts', {
      params: { path: path(businessId) },
    }),
  );
  return res.accounts;
}

/** One page of the day book; pass the previous page's `nextCursor` for the next. */
export async function fetchDayBook(
  client: PolicyClient,
  businessId: string,
  f: DayBookFilters,
  cursor?: string | null,
  limit = 50,
): Promise<LedgerDayBook> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/ledger/day-book', {
      params: {
        path: path(businessId),
        query: {
          from: f.from,
          to: f.to,
          currency: f.currency,
          limit,
          ...(f.sourceType ? { sourceType: f.sourceType } : {}),
          ...(cursor ? { cursor } : {}),
        },
      },
    }),
  );
}

export async function fetchStatement(
  client: PolicyClient,
  businessId: string,
  accountId: string,
  f: StatementFilters,
): Promise<LedgerStatement> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/ledger/accounts/{accountId}/statement', {
      params: {
        path: { businessId, accountId },
        query: {
          from: f.from,
          to: f.to,
          currency: f.currency,
          ...partyQuery(f.party ?? undefined),
        },
      },
    }),
  );
}

export async function fetchTrialBalance(
  client: PolicyClient,
  businessId: string,
  asOf: string,
  currency: string,
): Promise<TrialBalance> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/ledger/trial-balance', {
      params: { path: path(businessId), query: { asOf, currency } },
    }),
  );
}

export async function fetchProfitAndLoss(
  client: PolicyClient,
  businessId: string,
  r: ProfitAndLossFilters,
): Promise<ProfitAndLoss> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/ledger/profit-and-loss', {
      params: { path: path(businessId), query: pnlQuery(r) },
    }),
  );
}

function pnlQuery(r: ProfitAndLossFilters) {
  return {
    from: r.from,
    to: r.to,
    currency: r.currency,
    ...(r.compare ? { compare: r.compare } : {}),
  };
}

export async function fetchPeriodLockHistory(
  client: PolicyClient,
  businessId: string,
): Promise<PeriodLockChange[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/ledger/period-lock/history', {
      params: { path: path(businessId) },
    }),
  );
  return res.changes;
}

/** Close the books through a day (owners and the accountant; audited). */
export async function setPeriodLock(
  client: PolicyClient,
  businessId: string,
  lockedThrough: string,
): Promise<PeriodLock> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/ledger/period-lock', {
      params: { path: path(businessId) },
      body: { lockedThrough },
    }),
  );
}

// ── Export to Tally (RX-32; MANAGER+ and the accountant; audited) ──────

export type TallyExport = Schema<'AccountingExportDto'>;
export type TallyExportList = Schema<'AccountingExportListResponseDto'>;

/** The Tally files made for this business, newest first. */
export async function fetchTallyExports(
  client: PolicyClient,
  businessId: string,
  offset = 0,
  limit = 10,
): Promise<TallyExportList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/ledger/tally/exports', {
      params: { path: path(businessId), query: { offset: String(offset), limit: String(limit) } },
    }),
  );
}

/** Build the TallyPrime file (masters + vouchers) from the journal for a period. */
export async function createTallyExport(
  client: PolicyClient,
  businessId: string,
  range: { from: string; to: string },
): Promise<TallyExport> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/ledger/tally/exports', {
      params: { path: path(businessId) },
      body: { from: range.from, to: range.to },
    }),
  );
  return res.export;
}

/** The file again (any number of times; each download is audited). */
export function downloadTallyExport(
  client: PolicyClient,
  businessId: string,
  exportId: string,
): Promise<Blob> {
  return blob(
    client.api.GET('/api/v1/business/{businessId}/ledger/tally/exports/{id}/download', {
      params: { path: { businessId, id: exportId } },
      parseAs: 'blob',
    }),
  );
}

/** The download name: `tally-<from>_to_<to>.xml`. */
export function tallyExportFileName(e: Pick<TallyExport, 'from' | 'to'>): string {
  return `tally-${e.from}_to_${e.to}.xml`;
}

// ── CSV exports (MANAGER+ and the accountant; each download is audited) ──

async function blob(result: unknown): Promise<Blob> {
  return (await unwrap(result as never)) as Blob;
}

export function exportDayBookCsv(
  client: PolicyClient,
  businessId: string,
  f: DayBookFilters,
): Promise<Blob> {
  return blob(
    client.api.GET('/api/v1/business/{businessId}/ledger/day-book/export', {
      params: {
        path: path(businessId),
        query: {
          from: f.from,
          to: f.to,
          currency: f.currency,
          ...(f.sourceType ? { sourceType: f.sourceType } : {}),
        },
      },
      parseAs: 'blob',
    }),
  );
}

export function exportStatementCsv(
  client: PolicyClient,
  businessId: string,
  accountId: string,
  f: StatementFilters,
): Promise<Blob> {
  return blob(
    client.api.GET('/api/v1/business/{businessId}/ledger/accounts/{accountId}/statement/export', {
      params: {
        path: { businessId, accountId },
        query: {
          from: f.from,
          to: f.to,
          currency: f.currency,
          ...partyQuery(f.party ?? undefined),
        },
      },
      parseAs: 'blob',
    }),
  );
}

export function exportTrialBalanceCsv(
  client: PolicyClient,
  businessId: string,
  asOf: string,
  currency: string,
): Promise<Blob> {
  return blob(
    client.api.GET('/api/v1/business/{businessId}/ledger/trial-balance/export', {
      params: { path: path(businessId), query: { asOf, currency } },
      parseAs: 'blob',
    }),
  );
}

export function exportProfitAndLossCsv(
  client: PolicyClient,
  businessId: string,
  r: ProfitAndLossFilters,
): Promise<Blob> {
  return blob(
    client.api.GET('/api/v1/business/{businessId}/ledger/profit-and-loss/export', {
      params: { path: path(businessId), query: pnlQuery(r) },
      parseAs: 'blob',
    }),
  );
}

// ── Periods on the business calendar ──────────────────────────────────

export type BooksPreset = 'this_month' | 'last_month' | 'fy_to_date' | 'last_fy';

export const BOOKS_PRESETS: readonly BooksPreset[] = [
  'this_month',
  'last_month',
  'fy_to_date',
  'last_fy',
];

/** A books preset as a `from`–`to` range ending no later than `today`. */
export function booksPresetRange(
  preset: BooksPreset,
  today: string,
  fyStartMonth: number,
): { from: string; to: string } {
  switch (preset) {
    case 'this_month':
      return { from: monthStart(today), to: today };
    case 'last_month': {
      const end = addDays(monthStart(today), -1);
      return { from: monthStart(end), to: end };
    }
    case 'fy_to_date':
      return { from: financialYearStart(today, fyStartMonth), to: today };
    case 'last_fy': {
      const thisStart = financialYearStart(today, fyStartMonth);
      const end = addDays(thisStart, -1);
      return { from: financialYearStart(end, fyStartMonth), to: end };
    }
  }
}

export function booksPresetOf(
  r: { from: string; to: string },
  today: string,
  fyStartMonth: number,
): BooksPreset | null {
  return (
    BOOKS_PRESETS.find((p) => {
      const x = booksPresetRange(p, today, fyStartMonth);
      return x.from === r.from && x.to === r.to;
    }) ?? null
  );
}

/** Longest books range a screen asks for (a financial year plus a leap day). */
export const BOOKS_RANGE_MAX_DAYS = 366;

/** The range in a URL when valid (`from ≤ to ≤ today`, ≤ 366 days), else this month. */
export function booksRangeFromParams(
  params: { get(name: string): string | null },
  today: string,
): { from: string; to: string } {
  const from = params.get('from');
  const to = params.get('to');
  if (
    from &&
    to &&
    isDateKey(from) &&
    isDateKey(to) &&
    from <= to &&
    to <= today &&
    spanDays(from, to) <= BOOKS_RANGE_MAX_DAYS
  ) {
    return { from, to };
  }
  return { from: monthStart(today), to: today };
}

/** A valid `asOf` from a URL, else today. */
export function booksAsOfFromParams(
  params: { get(name: string): string | null },
  today: string,
): string {
  const asOf = params.get('asOf');
  return asOf && isDateKey(asOf) && asOf <= today ? asOf : today;
}

/** The currency in the URL when the books hold it, else the business currency. */
export function booksCurrency(
  params: { get(name: string): string | null },
  overview: Pick<LedgerOverview, 'currency' | 'currencies'> | null | undefined,
): string | null {
  if (!overview) return null;
  const q = params.get('currency');
  if (q && overview.currencies.some((c) => c.currency === q)) return q;
  return overview.currency;
}

/** Whole calendar month ending on a month end (the usual close-through date). */
export function isMonthEnd(key: string): boolean {
  return isDateKey(key) && monthEnd(key) === key;
}
