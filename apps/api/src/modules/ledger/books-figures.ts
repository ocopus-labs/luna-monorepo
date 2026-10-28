import { Prisma, type PrismaClient } from '@prisma/client';
import { financialYearStartFor } from '@ocopus/domain';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
  zonedWallClockToUtc,
} from 'src/lib/common/utils/date.util';
import { dec, paisa, type Dec } from './journal-math';
import { PROJECTED_DOC_TYPES } from './ledger-projector';

/**
 * RX-45: small reads the balance sheet, the opening balances and the month
 * close share. Every statement is scoped by `business_id`.
 */

type Db = PrismaClient | Prisma.TransactionClient;

export interface BooksBusiness {
  businessId: string;
  currency: string;
  timeZone: string;
  /** Month (1–12) the financial year starts in (tax settings, else the locale default). */
  fyStartMonth: number;
  today: string;
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

/** The FY start month from a business row (the rule invoices number by). */
export function fyStartMonthOf(b: {
  settings?: unknown;
  currency?: string | null;
  address?: unknown;
}): number {
  const tax = rec(rec(b.settings).tax);
  const country = rec(b.address).country;
  return financialYearStartFor(tax.financialYearStart, {
    country: typeof country === 'string' ? country : null,
    currency: b.currency ?? null,
    taxRegime: typeof tax.regime === 'string' ? tax.regime : null,
  });
}

export async function booksBusiness(
  db: Db,
  businessId: string,
  now: Date = new Date(),
): Promise<BooksBusiness | null> {
  const b = await db.business.findUnique({
    where: { id: businessId },
    select: { currency: true, timezone: true, settings: true, address: true },
  });
  if (!b) return null;
  const timeZone =
    b.timezone && isValidTimeZone(b.timezone) ? b.timezone : 'UTC';
  return {
    businessId,
    currency: b.currency || 'INR',
    timeZone,
    fyStartMonth: fyStartMonthOf(b),
    today: formatDateOnlyInTz(now, timeZone),
  };
}

/** The instant the business day after `dateKey` starts (exclusive end of `dateKey`). */
export function endOfDayExclusive(dateKey: string, timeZone: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return zonedWallClockToUtc(y, m, d + 1, timeZone);
}

/**
 * Σ stock ledger value (signed, at WAC) of rows performed before the end of
 * `dateKey` in the business's time zone: what Stock in hand equals.
 */
export async function stockLedgerValueAsOf(
  db: Db,
  businessId: string,
  dateKey: string,
  timeZone: string,
): Promise<Dec> {
  const [row] = await db.$queryRaw<Array<{ v: unknown }>>(Prisma.sql`
    SELECT COALESCE(SUM(value), 0) AS v
      FROM stock_transactions
     WHERE business_id = ${businessId}
       AND performed_at < ${endOfDayExclusive(dateKey, timeZone)}`);
  return paisa(dec(row?.v ?? 0));
}

/** Documents of the projected types still waiting (or failing) to post. */
export async function pendingPostings(
  db: Db,
  businessId: string,
): Promise<{ pending: number; failing: number }> {
  const rows = await db.$queryRaw<
    Array<{ pending: bigint | number; failing: bigint | number }>
  >(Prisma.sql`
    SELECT COUNT(*) FILTER (WHERE attempts = 0) AS pending,
           COUNT(*) FILTER (WHERE attempts > 0) AS failing
      FROM accounting_outbox
     WHERE business_id = ${businessId} AND projected_at IS NULL
       AND doc_type IN (${Prisma.join([...PROJECTED_DOC_TYPES])})`);
  return {
    pending: Number(rows[0]?.pending ?? 0),
    failing: Number(rows[0]?.failing ?? 0),
  };
}

/**
 * One account's balance (debit − credit) through `dateKey`, by code, in one
 * currency, leaving out the entries of one projection unit (`unit_key`).
 */
export async function accountBalanceAsOf(
  db: Db,
  q: AccountBalanceQuery,
): Promise<Dec> {
  const { businessId, code, currency, dateKey, excludeUnitKey = null } = q;
  const [row] = await db.$queryRaw<Array<{ bal: unknown }>>(Prisma.sql`
    SELECT COALESCE(SUM(l.debit - l.credit), 0) AS bal
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${businessId}
      JOIN ledger_accounts a ON a.id = l.account_id AND a.business_id = ${businessId}
     WHERE l.business_id = ${businessId} AND a.code = ${code}
       AND e.currency = ${currency} AND e.entry_date <= ${dateKey}::date
       ${excludeUnitKey ? Prisma.sql`AND e.unit_key <> ${excludeUnitKey}` : Prisma.empty}`);
  return paisa(dec(row?.bal ?? 0));
}

/** One account's balance query: its code, in one currency, through a day. */
export interface AccountBalanceQuery {
  businessId: string;
  code: string;
  currency: string;
  dateKey: string;
  /** Leave one unit's entries out (e.g. the opening's own). */
  excludeUnitKey?: string | null;
}

/** Σ debit − credit of every line on one party sub-ledger kind of an account (as of today). */
export async function partyControlBalance(
  db: Db,
  businessId: string,
  code: string,
  partyType: 'customer' | 'supplier',
  currency: string,
  dateKey: string,
): Promise<Dec> {
  const [row] = await db.$queryRaw<Array<{ bal: unknown }>>(Prisma.sql`
    SELECT COALESCE(SUM(l.debit - l.credit), 0) AS bal
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${businessId}
      JOIN ledger_accounts a ON a.id = l.account_id AND a.business_id = ${businessId}
     WHERE l.business_id = ${businessId} AND a.code = ${code}
       AND l.party_type = ${partyType} AND l.party_id IS NOT NULL
       AND e.currency = ${currency} AND e.entry_date <= ${dateKey}::date`);
  return paisa(dec(row?.bal ?? 0));
}
