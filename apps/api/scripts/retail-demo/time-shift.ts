/**
 * How seeded history is made: each day's work runs through the real
 * services now, then everything it wrote moves back to its day. Every
 * timestamp written in the window, in every tenant table except the
 * append-only ones and the rebuilt `sales_daily*`, moves by the same
 * offset, so a bill, its payments, stock movements and credit notes stay
 * together. Only rows of the seeded outlets (`ids`) are touched.
 */
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';

export const DAY_MS = 86_400_000;

/** Tables never touched by the time shift (append-only or rebuilt). */
const NO_SHIFT = new Set([
  'audit_logs',
  'franchise_audit_logs',
  'platform_audit_logs',
  'journal_entries',
  'journal_lines',
  // RX-45: a lock only moves forward (trigger).
  'ledger_period_locks',
  'ledger_period_closes',
  'customer_consent_events',
  'sales_daily',
  'sales_daily_days',
  'sales_daily_items',
  'sales_daily_events',
]);

/**
 * Date (not timestamp) columns the services fill with *today* that follow
 * their row's shift, by whole days. Never a column the seed passes a
 * history date into (a supplier invoice date), which would move twice.
 */
export const SHIFT_DATES: Record<string, string[]> = {
  stock_transfers: ['challan_date', 'invoice_date', 'credit_note_date'],
  einvoice_documents: ['doc_date'],
  orders: ['due_date'],
  purchase_returns: ['debit_note_date'],
  vendor_payments: ['paid_on'],
  customer_receipts: ['received_on'],
  alteration_tickets: ['due_date'],
  expenses: ['expense_date'],
};

/**
 * Tables with no `created_at` whose rows are a day's work all the same, by
 * the column that dates the row. Left behind, a receipt books its stock on
 * the day the seed ran while the stock ledger has it on its history day
 * (the month close then reports a stock difference).
 */
export const ROW_TIME: Record<string, string> = {
  purchase_receipts: 'received_at',
  stock_transfer_receipts: 'received_at',
};

/** `rowTime` picks the rows a window moves (`created_at` unless `ROW_TIME`). */
export type ShiftPlan = Array<{
  table: string;
  columns: string[];
  rowTime: string;
}>;

export async function shiftPlan(prisma: PrismaService): Promise<ShiftPlan> {
  const rows = await prisma.$queryRaw<
    { table_name: string; column_name: string }[]
  >`
    SELECT c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
       AND c.data_type LIKE 'timestamp%'
       AND EXISTS (SELECT 1 FROM information_schema.columns b
                    WHERE b.table_schema = 'public' AND b.table_name = c.table_name
                      AND b.column_name = 'business_id')
       AND (c.table_name = ANY(${Object.keys(ROW_TIME)}::text[])
            OR EXISTS (SELECT 1 FROM information_schema.columns b
                    WHERE b.table_schema = 'public' AND b.table_name = c.table_name
                      AND b.column_name = 'created_at'))
     ORDER BY 1, 2`;
  return planFromColumns(rows);
}

/** The shift plan from (table, timestamp column) rows: pure, for the spec. */
export function planFromColumns(
  rows: Array<{ table_name: string; column_name: string }>,
): ShiftPlan {
  const by = new Map<string, string[]>();
  for (const r of rows) {
    if (NO_SHIFT.has(r.table_name)) continue;
    by.set(r.table_name, [...(by.get(r.table_name) ?? []), r.column_name]);
  }
  return [...by].map(([table, columns]) => ({
    table,
    columns,
    rowTime: ROW_TIME[table] ?? 'created_at',
  }));
}

/**
 * Move every row the outlets `scope.ids` created in the window (and each of
 * its timestamps that falls in it) by `deltaMs`.
 */
export async function shiftWindow(
  scope: { prisma: PrismaService; plan: ShiftPlan; ids: string[] },
  window: { from: Date; to: Date },
  deltaMs: number,
): Promise<void> {
  const delta = `${Math.round(deltaMs)} milliseconds`;
  const days = Math.round(deltaMs / DAY_MS);
  for (const { table, columns, rowTime } of scope.plan) {
    const sets = columns.map(
      (c) =>
        `"${c}" = CASE WHEN "${c}" BETWEEN $2 AND $3 THEN "${c}" + $4::interval ELSE "${c}" END`,
    );
    for (const d of SHIFT_DATES[table] ?? [])
      sets.push(`"${d}" = "${d}" + ${days}`);
    await scope.prisma.$executeRawUnsafe(
      `UPDATE "${table}" SET ${sets.join(', ')}
        WHERE business_id = ANY($1::text[]) AND "${rowTime}" BETWEEN $2 AND $3`,
      scope.ids,
      window.from,
      window.to,
      delta,
    );
  }
}

/** `YYYY-MM-DD` of `daysAgo` on the `tz` clock. */
export const dayKey = (daysAgo: number, now: Date, tz: string) =>
  formatDateOnlyInTz(new Date(now.getTime() - daysAgo * DAY_MS), tz);

/** An instant on day `key` at `hh:mm` IST (+05:30, the seeds' zone). */
export const istAt = (key: string, hh: number, mm = 0) =>
  new Date(
    `${key}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`,
  );
