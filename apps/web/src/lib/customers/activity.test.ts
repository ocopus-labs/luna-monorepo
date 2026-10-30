import { describe, expect, it } from 'vitest';
import type { CustomerActivity } from '@ocopus/client-core';
import {
  hasMonthVisits,
  monthBars,
  monthLabel,
  onceRecently,
  recencyMatrix,
  slipping,
} from './activity';

const REC = ['r30', 'r90', 'r180', 'r365', 'older'] as const;
const FREQ = ['f1', 'f2', 'f4', 'f10'] as const;

function activity(
  cells: Partial<Record<string, number>> = {},
  months?: CustomerActivity['months'],
): CustomerActivity {
  const recency = REC.flatMap((r) =>
    FREQ.map((f) => ({ recency: r, frequency: f, customers: cells[`${r}|${f}`] ?? 0 })),
  );
  return {
    months: months ?? [
      { month: '2026-09', newCustomers: 0, returningCustomers: 0 },
      { month: '2026-10', newCustomers: 0, returningCustomers: 0 },
    ],
    recency,
    neverVisited: 0,
    withVisits: recency.reduce((s, c) => s + c.customers, 0),
  };
}

describe('customers › who comes back (UI-4e)', () => {
  it('lays out recency rows (most recent first) × visit columns, with every cell', () => {
    const mx = recencyMatrix(activity({ 'r30|f1': 4, 'older|f10': 2 }));
    expect(mx.rows.map((r) => r.id)).toEqual([...REC]);
    expect(mx.columns.map((c) => c.id)).toEqual([...FREQ]);
    expect(mx.cells).toHaveLength(5);
    expect(mx.cells.every((row) => row.length === 4)).toBe(true);
    expect(mx.cells[0]![0]).toMatchObject({ value: 4, short: '4' });
    expect(mx.cells[4]![3]).toMatchObject({ value: 2, short: '2' });
    // An empty cell carries no number inside it, only the reading.
    expect(mx.cells[1]![1]).toMatchObject({ value: 0, short: '' });
  });

  it('carries counts only: no names or contacts in any cell text', () => {
    const mx = recencyMatrix(activity({ 'r30|f2': 12 }));
    expect(mx.cells[0]![1]!.display).toMatch(/12/);
    expect(JSON.stringify(mx)).not.toMatch(/@|\+91|phone|email/i);
  });

  it('bars split returning from first visits per month', () => {
    const a = activity({}, [
      { month: '2026-09', newCustomers: 3, returningCustomers: 5 },
      { month: '2026-10', newCustomers: 1, returningCustomers: 0 },
    ]);
    const bars = monthBars(a);
    expect(bars.map((b) => b.id)).toEqual(['2026-09', '2026-10']);
    expect(bars[0]!.values).toEqual({ returning: 5, fresh: 3 });
    expect(hasMonthVisits(a)).toBe(true);
    expect(hasMonthVisits(activity())).toBe(false);
  });

  it('labels a month without moving it across a zone', () => {
    expect(monthLabel('2026-10')).toMatch(/Oct/);
    expect(monthLabel('2026-01')).toMatch(/2026/);
  });

  it('counts the people to win back', () => {
    const a = activity({ 'r30|f1': 2, 'r90|f1': 3, 'r90|f2': 9, 'r365|f1': 4, 'older|f4': 1 });
    expect(onceRecently(a)).toBe(5);
    expect(slipping(a)).toBe(5);
  });
});
