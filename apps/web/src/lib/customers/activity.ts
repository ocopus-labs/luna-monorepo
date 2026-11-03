import { formatCount, formatMonthYear, type CustomerActivity } from '@ocopus/client-core';
import type { MatrixAxisItem, MatrixCell } from '@ocopus/ui/charts';
import { m } from '@ocopus/i18n/messages';

/**
 * The customers page's "Who comes back" charts (UI-4e), from the server's
 * counts (`GET …/customers/activity`). Counts only: no name, contact or
 * amount reaches a chart, a tooltip or its table.
 */

type Recency = CustomerActivity['recency'][number]['recency'];
type Frequency = CustomerActivity['recency'][number]['frequency'];

const RECENCY: readonly Recency[] = ['r30', 'r90', 'r180', 'r365', 'older'];
const FREQUENCY: readonly Frequency[] = ['f1', 'f2', 'f4', 'f10'];

function recencyLabel(r: Recency): { label: string; longLabel: string } {
  switch (r) {
    case 'r30':
      return { label: m.cust_u4_rec_30(), longLabel: m.cust_u4_rec_30_long() };
    case 'r90':
      return { label: m.cust_u4_rec_90(), longLabel: m.cust_u4_rec_90_long() };
    case 'r180':
      return { label: m.cust_u4_rec_180(), longLabel: m.cust_u4_rec_180_long() };
    case 'r365':
      return { label: m.cust_u4_rec_365(), longLabel: m.cust_u4_rec_365_long() };
    default:
      return { label: m.cust_u4_rec_older(), longLabel: m.cust_u4_rec_older_long() };
  }
}

function frequencyLabel(f: Frequency): { label: string; longLabel: string } {
  switch (f) {
    case 'f1':
      return { label: m.cust_u4_freq_1(), longLabel: m.cust_u4_freq_1_long() };
    case 'f2':
      return { label: m.cust_u4_freq_2(), longLabel: m.cust_u4_freq_2_long() };
    case 'f4':
      return { label: m.cust_u4_freq_4(), longLabel: m.cust_u4_freq_4_long() };
    default:
      return { label: m.cust_u4_freq_10(), longLabel: m.cust_u4_freq_10_long() };
  }
}

export interface RecencyMatrix {
  rows: MatrixAxisItem[];
  columns: MatrixAxisItem[];
  cells: MatrixCell[][];
}

/** Last visit (rows, most recent first) × number of visits (columns). */
export function recencyMatrix(a: CustomerActivity): RecencyMatrix {
  const at = new Map(a.recency.map((c) => [`${c.recency}|${c.frequency}`, c.customers]));
  return {
    rows: RECENCY.map((id) => ({ id, ...recencyLabel(id) })),
    columns: FREQUENCY.map((id) => ({ id, ...frequencyLabel(id) })),
    cells: RECENCY.map((r) =>
      FREQUENCY.map((f) => {
        const n = at.get(`${r}|${f}`) ?? 0;
        return {
          value: n,
          display: m.cust_u4_customers_count({ count: n, shown: formatCount(n) }),
          short: n > 0 ? formatCount(n) : '',
        };
      }),
    ),
  };
}

export interface MonthDatum {
  id: string;
  label: string;
  longLabel: string;
  values: Record<'returning' | 'fresh', number>;
  display: Record<'returning' | 'fresh', string>;
}

/** `YYYY-MM` → "Oct 2026", read at mid-month UTC so no zone moves it. */
export function monthLabel(key: string): string {
  return formatMonthYear(`${key}-15T12:00:00Z`, { timeZone: 'UTC' });
}

/** The six months, oldest first: returning (lime, the answer) under new. */
export function monthBars(a: CustomerActivity): MonthDatum[] {
  return a.months.map((mo) => {
    const label = monthLabel(mo.month);
    return {
      id: mo.month,
      label,
      longLabel: label,
      values: { returning: mo.returningCustomers, fresh: mo.newCustomers },
      display: {
        returning: m.cust_u4_customers_count({
          count: mo.returningCustomers,
          shown: formatCount(mo.returningCustomers),
        }),
        fresh: m.cust_u4_customers_count({
          count: mo.newCustomers,
          shown: formatCount(mo.newCustomers),
        }),
      },
    };
  });
}

/** Whether the months carry any visit at all (else the bar chart is left out). */
export function hasMonthVisits(a: CustomerActivity): boolean {
  return a.months.some((mo) => mo.newCustomers + mo.returningCustomers > 0);
}

/**
 * Customers who came in the last 90 days but only once: the people a
 * campaign or a call would bring back. Rows r30 and r90, column f1.
 */
export function onceRecently(a: CustomerActivity): number {
  return a.recency
    .filter((c) => (c.recency === 'r30' || c.recency === 'r90') && c.frequency === 'f1')
    .reduce((s, c) => s + c.customers, 0);
}

/** Customers whose last visit was more than six months ago (r365 + older). */
export function slipping(a: CustomerActivity): number {
  return a.recency
    .filter((c) => c.recency === 'r365' || c.recency === 'older')
    .reduce((s, c) => s + c.customers, 0);
}
