import { Prisma } from '@prisma/client';
import type { AccountingDocType } from '@ocopus/domain';
import type { AccountRef } from './chart-of-accounts';

/**
 * RX-28: the pure journal arithmetic the projections share. Money is
 * `Prisma.Decimal` rounded to the paisa (half up) everywhere; nothing here
 * touches the database.
 */

export type Dec = Prisma.Decimal;
export const ZERO = (): Dec => new Prisma.Decimal(0);

/** A money value from a column or order JSON as a Decimal; junk is 0. */
export function dec(value: unknown): Dec {
  if (value instanceof Prisma.Decimal) return value;
  if (value === null || value === undefined) return ZERO();
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return ZERO();
  return new Prisma.Decimal(String(n));
}

export const paisa = (d: Dec): Dec =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

export type PartyType = 'customer' | 'supplier';

/** One side of a desired entry, before it is written. */
export interface DesiredLine {
  account: AccountRef;
  debit: Dec;
  credit: Dec;
  partyType?: PartyType | null;
  partyId?: string | null;
}

/** The journal entry a document should have, as the projection sees it. */
export interface DesiredEntry {
  sourceType: AccountingDocType;
  sourceId: string;
  currency: string;
  /** The document's own date, `YYYY-MM-DD` on the business calendar. */
  documentDate: string;
  narration: string;
  lines: DesiredLine[];
}

/** A signed amount on `account`: positive = debit, negative = credit. */
export interface SignedLine {
  account: AccountRef;
  amount: Dec;
  partyType?: PartyType | null;
  partyId?: string | null;
}

const lineKey = (l: {
  account: AccountRef;
  partyType?: string | null;
  partyId?: string | null;
}) => `${l.account.code}|${l.partyType ?? ''}|${l.partyId ?? ''}`;

/**
 * Turn signed amounts into entry lines: rounded to the paisa, merged per
 * (account, party) into one net line, zero lines dropped, sorted. Throws
 * when the result doesn't balance: a projection bug, never input (the DB's
 * deferred trigger would refuse it anyway).
 */
export function buildLines(signed: readonly SignedLine[]): DesiredLine[] {
  const net = new Map<string, SignedLine>();
  for (const s of signed) {
    const amount = paisa(s.amount);
    if (amount.isZero()) continue;
    const k = lineKey(s);
    const prev = net.get(k);
    net.set(
      k,
      prev ? { ...prev, amount: prev.amount.plus(amount) } : { ...s, amount },
    );
  }
  const lines: DesiredLine[] = [];
  for (const s of net.values()) {
    if (s.amount.isZero()) continue;
    lines.push({
      account: s.account,
      debit: s.amount.isPositive() ? s.amount : ZERO(),
      credit: s.amount.isNegative() ? s.amount.negated() : ZERO(),
      partyType: s.partyType ?? null,
      partyId: s.partyType ? (s.partyId ?? null) : null,
    });
  }
  lines.sort((a, b) => {
    const ka = `${a.debit.isZero() ? 1 : 0}|${lineKey(a)}`;
    const kb = `${b.debit.isZero() ? 1 : 0}|${lineKey(b)}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  assertBalanced(lines);
  return lines;
}

export function totals(lines: readonly { debit: Dec; credit: Dec }[]): {
  debit: Dec;
  credit: Dec;
} {
  let debit = ZERO();
  let credit = ZERO();
  for (const l of lines) {
    debit = debit.plus(l.debit);
    credit = credit.plus(l.credit);
  }
  return { debit, credit };
}

/** Debits = credits, both > 0, at least two lines (empty is allowed: no entry). */
export function assertBalanced(
  lines: readonly { debit: Dec; credit: Dec }[],
): void {
  if (lines.length === 0) return;
  const t = totals(lines);
  if (lines.length < 2 || !t.debit.equals(t.credit) || t.debit.isZero()) {
    throw new Error(
      `Unbalanced journal entry: ${lines.length} line(s), debits ${t.debit.toFixed(2)}, credits ${t.credit.toFixed(2)}`,
    );
  }
}

/**
 * The canonical form of an entry for comparison: what it posts, to which
 * account and party, on which date, in which currency. The narration is
 * left out (wording never re-posts a document).
 */
export function entryFingerprint(e: {
  sourceType: string;
  sourceId: string;
  currency: string;
  documentDate: string;
  lines: readonly {
    account: { code: string };
    debit: Dec;
    credit: Dec;
    partyType?: string | null;
    partyId?: string | null;
  }[];
}): string {
  const lines = e.lines
    .map(
      (l) =>
        `${l.account.code}|${l.partyType ?? ''}|${l.partyId ?? ''}|${paisa(l.debit).toFixed(2)}|${paisa(l.credit).toFixed(2)}`,
    )
    .sort();
  return [e.sourceType, e.sourceId, e.currency, e.documentDate, ...lines].join(
    '\n',
  );
}

/**
 * Split `total` over `weights` in proportion, to the paisa, so the parts
 * add up to `total` exactly (largest remainder; ties by key). All-zero or
 * empty weights put everything on `fallback`.
 */
export function allocate(
  total: Dec,
  weights: ReadonlyMap<string, Dec>,
  fallback: string,
): Map<string, Dec> {
  const out = new Map<string, Dec>();
  const t = paisa(total);
  if (t.isZero()) return out;
  const entries = [...weights.entries()]
    .filter(([, w]) => w.isPositive())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const sum = entries.reduce((s, [, w]) => s.plus(w), ZERO());
  if (entries.length === 0 || sum.isZero()) {
    out.set(fallback, t);
    return out;
  }
  const cents = t.times(100);
  let floorSum = ZERO();
  const parts = entries.map(([k, w]) => {
    const exact = cents.times(w).dividedBy(sum);
    const floor = exact.toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN);
    floorSum = floorSum.plus(floor);
    return { k, floor, rem: exact.minus(floor) };
  });
  // A negative total floors away from zero; the remainder pass still works
  // on |cents| because `left` carries the sign.
  let left = cents.minus(floorSum);
  const step = left.isNegative()
    ? new Prisma.Decimal(-1)
    : new Prisma.Decimal(1);
  const order = [...parts].sort((a, b) =>
    step.isPositive() ? b.rem.comparedTo(a.rem) : a.rem.comparedTo(b.rem),
  );
  let i = 0;
  while (!left.isZero() && order.length > 0) {
    const p = order[i % order.length];
    p.floor = p.floor.plus(step);
    left = left.minus(step);
    i += 1;
  }
  for (const p of parts) {
    const v = p.floor.dividedBy(100);
    if (!v.isZero()) out.set(p.k, v);
  }
  return out;
}

/** A reversal's lines: every debit becomes a credit and back. */
export function reversedLines<T extends { debit: Dec; credit: Dec }>(
  lines: readonly T[],
): T[] {
  return lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
}

/** `YYYY-MM-DD` + `days`. */
export function shiftDateKey(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** The books date: the document date, or the first open day after a lock. */
export function bookDate(
  documentDate: string,
  lockedThrough: string | null,
): string {
  if (lockedThrough && documentDate <= lockedThrough) {
    return shiftDateKey(lockedThrough, 1);
  }
  return documentDate;
}
