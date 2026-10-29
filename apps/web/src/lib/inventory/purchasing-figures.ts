import type { PayableToBill } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { PAYABLE_AGEING_BUCKETS, type PayableAgeingBucket } from '@ocopus/domain/browser';
import { moneyText, type Bucket, type MiniSegment } from '@ocopus/ui';
import { ageingBucketLabel } from './payables';

/**
 * UI-4c view helpers for the purchasing pages (Payables, Bills, a
 * supplier's page): the context bars and day counts. Every amount is the
 * server's; nothing here adds money.
 */

/** Whole days from `from` to `asOf` (both `YYYY-MM-DD`, business calendar); 0 when unknown. */
export function daysAgo(asOf: string | null | undefined, from: string | null | undefined): number {
  if (!asOf || !from) return 0;
  const a = Date.parse(`${asOf.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.round((a - b) / 86_400_000));
}

/** Goods received but not billed yet, by days since they arrived (this week hatched: still fresh). */
export function toBillSegments(t: PayableToBill): MiniSegment[] {
  const part = (
    id: string,
    label: string,
    value: string,
    tone: MiniSegment['tone'],
    hatched = false,
  ): MiniSegment => ({
    id,
    label,
    value: Number(value),
    display: moneyText(value, t.currency)?.short ?? '',
    tone,
    hatched,
  });
  return [
    part('week', m.inv_u4_age_week(), t.thisWeek.value, 1, true),
    part('weeks', m.inv_u4_age_weeks(), t.thisMonth.value, 1),
    part('older', m.inv_u4_age_older(), t.older.value, 'warning'),
  ];
}

/** `+919000030001` → `+91 90000 30001` (Indian mobiles); anything else as given. */
export function phoneText(raw: string): string {
  const t = raw.replace(/[\s-]/g, '');
  const in10 = /^(?:\+?91)?([6-9]\d{4})(\d{5})$/.exec(t);
  return in10 ? `+91 ${in10[1]} ${in10[2]}` : raw;
}

export interface MonthFlow {
  /** `YYYY-MM`. */
  month: string;
  /** Raised what is owed (bills, the opening balance). */
  billed: number;
  /** Lowered it (payments, debit notes). */
  settled: number;
}

/**
 * A supplier statement's rows by calendar month: billed (credits) and
 * settled (debits), in the statement's own order. Display only: the chart
 * draws the server's figures per month; the table keeps the exact amounts.
 */
export function statementMonths(
  rows: ReadonlyArray<{ date: string; debit: string; credit: string }>,
): MonthFlow[] {
  const by = new Map<string, MonthFlow>();
  for (const r of rows) {
    const month = r.date.slice(0, 7);
    const f = by.get(month) ?? { month, billed: 0, settled: 0 };
    f.billed += Number(r.credit) || 0;
    f.settled += Number(r.debit) || 0;
    by.set(month, f);
  }
  return [...by.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/**
 * The ageing as one bar (archetypes §3 "Buckets are one bar"): not yet due
 * hatched, then the past-due buckets from warning to destructive. Each
 * bucket carries its compact amount; zero buckets drop out in `BucketBar`.
 * Shared by an outlet's Payables (UI-4c), a supplier's page and HQ ›
 * Purchasing (UI-4a).
 */
export function ageingBuckets(c: {
  ageing: Record<PayableAgeingBucket, string>;
  currency: string;
}): Bucket[] {
  const tone: Record<PayableAgeingBucket, Bucket['tone']> = {
    not_due: 1,
    d0_30: 'warning',
    d31_60: 6,
    d61_90: 'destructive',
    d90_plus: 4,
  };
  return PAYABLE_AGEING_BUCKETS.map((b) => {
    const t = moneyText(c.ageing[b], c.currency);
    return {
      id: b,
      label: ageingBucketLabel(b),
      value: Number(c.ageing[b] ?? 0),
      display: t?.short ?? '',
      exact: t?.exact,
      tone: tone[b],
      hatched: b === 'not_due',
    };
  });
}
