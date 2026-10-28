import { Prisma } from '@prisma/client';

/**
 * RX-46 retail report arithmetic, kept pure so every figure has a
 * hand-checked unit test (`retail-math.spec.ts`). The SQL in `retail.ts`
 * only gathers per-stock-item facts; the definitions live here:
 *
 *  - **Sell-through** = units sold ÷ (opening units + units received), for
 *    the period. Null when nothing was available.
 *  - **Stock ageing**: today's on-hand split into age buckets by FIFO
 *    receipt layers (the newest receipts are assumed to be what is still on
 *    the shelf). Each bucket is **valued at the item's weighted average
 *    cost**, not the layer's own receipt cost, so the buckets add up to the
 *    stock valuation exactly; on-hand older than every receipt on record is
 *    "no receipt on record".
 *  - **ABC**: rows ranked by value, best first; a row's class is decided by
 *    the cumulative share **before** it (the row that crosses a threshold
 *    belongs to the higher class), so the top seller is always A. Rows with
 *    no positive value are C.
 *  - **GMROI** = gross margin ÷ average inventory at cost, where the average
 *    is the mean of the opening and closing stock value of the period.
 *  - **Size curve**: each size's share of units sold vs its share of units
 *    on hand, in percentage points.
 */

type Dec = Prisma.Decimal;
const D = (v: Prisma.Decimal.Value | null | undefined): Dec =>
  new Prisma.Decimal(v ?? 0);
const ZERO = (): Dec => new Prisma.Decimal(0);
const r2 = (d: Dec): Dec => d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

/** A ratio to 4 dp (0.1234 = 12.34 %), or null for a zero/negative base. */
export function ratio(num: Dec, den: Dec): number | null {
  if (!den.greaterThan(0)) return null;
  return num
    .div(den)
    .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
}

// ── Sell-through ───────────────────────────────────────────────────────

export interface SellThroughInput {
  opening: Prisma.Decimal.Value;
  received: Prisma.Decimal.Value;
  sold: Prisma.Decimal.Value;
}

/**
 * Sold ÷ (opening + received). Opening below zero (stock sold before it was
 * received) counts as zero, so a negative opening never inflates the rate.
 */
export function sellThrough(x: SellThroughInput): number | null {
  const opening = Prisma.Decimal.max(D(x.opening), 0);
  return ratio(D(x.sold), opening.plus(D(x.received)));
}

// ── Stock ageing ───────────────────────────────────────────────────────

/** Bucket edges in days (each inclusive upper bound); the last bucket is open. */
export const DEFAULT_AGE_EDGES: readonly number[] = [30, 60, 90, 180, 365];

/** Parse `30,60,90` into ascending positive edges; null when malformed. */
export function parseAgeEdges(raw: string | undefined): number[] | null {
  if (raw === undefined || raw.trim() === '') return [...DEFAULT_AGE_EDGES];
  const parts = raw.split(',').map((s) => s.trim());
  if (parts.length > 8) return null;
  const out: number[] = [];
  for (const p of parts) {
    const n = parseAgeEdge(p, out[out.length - 1] ?? 0);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

/** One edge: 1–4 digits, above the previous edge (and at least 1). */
function parseAgeEdge(p: string, previous: number): number | null {
  if (!/^\d{1,4}$/.test(p)) return null;
  const n = Number(p);
  return n > previous ? n : null;
}

/** Bucket keys for edges: `0-30`, `31-60`, …, `366+`. */
export function ageBucketKeys(edges: readonly number[]): string[] {
  const keys: string[] = [];
  let lo = 0;
  for (const e of edges) {
    keys.push(`${lo}-${e}`);
    lo = e + 1;
  }
  keys.push(`${lo}+`);
  return keys;
}

/** Index of the bucket an age (whole days) falls in. */
export function ageBucketIndex(
  ageDays: number,
  edges: readonly number[],
): number {
  const i = edges.findIndex((e) => ageDays <= e);
  return i === -1 ? edges.length : i;
}

/** Whole days from `day` to `today` (both `YYYY-MM-DD`, business calendar). */
export function daysBetween(day: string, today: string): number {
  const a = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
  const b = Date.UTC(
    +today.slice(0, 4),
    +today.slice(5, 7) - 1,
    +today.slice(8, 10),
  );
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

export interface ReceiptLayer {
  /** Business-calendar day the goods came in. */
  day: string;
  qty: Prisma.Decimal.Value;
}

export interface ItemAgeing {
  /** Units per bucket (`ageBucketKeys(edges)` order). */
  qty: Dec[];
  /** Value per bucket at WAC; Σ = `round(onHand × WAC, 2)` exactly. */
  value: Dec[];
  /** Units on hand older than every receipt on record. */
  unknownQty: Dec;
  unknownValue: Dec;
  /** Age of the oldest unit with a receipt date, or null. */
  oldestDays: number | null;
}

/**
 * FIFO ageing of one stock item: walk receipts newest first and give each
 * the part of today's on-hand it still covers; what no receipt covers is
 * "no receipt on record". Values are qty × WAC rounded per bucket, with the
 * rounding remainder put on the largest-value bucket so the item's buckets
 * add up to its valuation (`round(max(onHand, 0) × WAC, 2)`) to the paisa.
 */
export function fifoAgeing(
  stock: AgeingStock,
  today: string,
  edges: readonly number[],
): ItemAgeing {
  const onHand = Prisma.Decimal.max(D(stock.onHand), 0);
  const { qty, left, oldestDays } = fillAgeBuckets(
    onHand,
    stock.receiptsNewestFirst,
    { today, edges },
  );
  const unknownQty = left.greaterThan(0) ? left : ZERO();
  const avg = D(stock.avgCost);
  const value = qty.map((q) => r2(q.times(avg)));
  const unknownValue = r2(unknownQty.times(avg));
  const sum = value.reduce((t, v) => t.plus(v), unknownValue);
  const diff = r2(onHand.times(avg)).minus(sum);
  return {
    qty,
    value,
    unknownQty,
    unknownValue: placeRemainder(diff, { qty, value, unknownValue }),
    oldestDays,
  };
}

/** One stock item to age: today's on-hand, its WAC and its receipts. */
export interface AgeingStock {
  onHand: Prisma.Decimal.Value;
  avgCost: Prisma.Decimal.Value;
  receiptsNewestFirst: readonly ReceiptLayer[];
}

/**
 * Walk receipts newest first, giving each the part of `onHand` it still
 * covers, into its age bucket. `left` is what no receipt covers.
 */
function fillAgeBuckets(
  onHand: Dec,
  receiptsNewestFirst: readonly ReceiptLayer[],
  at: { today: string; edges: readonly number[] },
): { qty: Dec[]; left: Dec; oldestDays: number | null } {
  const qty = Array.from({ length: at.edges.length + 1 }, ZERO);
  let left = onHand;
  let oldest = -1;
  for (const r of receiptsNewestFirst) {
    if (!left.greaterThan(0)) break;
    const q = D(r.qty);
    if (!q.greaterThan(0)) continue;
    const take = Prisma.Decimal.min(q, left);
    const age = daysBetween(r.day, at.today);
    const bucket = ageBucketIndex(age, at.edges);
    qty[bucket] = qty[bucket].plus(take);
    oldest = Math.max(oldest, age);
    left = left.minus(take);
  }
  return { qty, left, oldestDays: oldest < 0 ? null : oldest };
}

/**
 * Put the rounding remainder `diff` on the biggest bucket (the first one
 * holding units on a tie with "unknown"), or on "unknown" when no bucket is
 * bigger. Returns the unknown value; a bucket's value is updated in place.
 */
function placeRemainder(
  diff: Dec,
  b: { qty: readonly Dec[]; value: Dec[]; unknownValue: Dec },
): Dec {
  if (diff.isZero()) return b.unknownValue;
  const best = remainderBucket(b);
  if (best === -1) return b.unknownValue.plus(diff);
  b.value[best] = b.value[best].plus(diff);
  return b.unknownValue;
}

/** Index of the bucket that takes the remainder, or -1 for "unknown". */
function remainderBucket(b: {
  qty: readonly Dec[];
  value: readonly Dec[];
  unknownValue: Dec;
}): number {
  const max = b.value.reduce(
    (m, v) => (v.greaterThan(m) ? v : m),
    b.unknownValue,
  );
  if (max.greaterThan(b.unknownValue)) {
    return b.value.findIndex((v) => v.equals(max));
  }
  // A tie with "unknown": the first bucket at that value that holds units.
  return b.value.findIndex((v, i) => v.equals(max) && !b.qty[i].isZero());
}

// ── ABC ────────────────────────────────────────────────────────────────

export interface AbcThresholds {
  /** Cumulative % of value that is class A (default 80). */
  a: number;
  /** The next % that is class B (default 15); C is the rest. */
  b: number;
}

export const DEFAULT_ABC: AbcThresholds = { a: 80, b: 15 };

export type AbcClass = 'A' | 'B' | 'C';

export interface AbcRanked<K> {
  key: K;
  value: Dec;
  /** Share of the positive total, 4 dp (0.25 = 25 %); 0 for rows ≤ 0. */
  share: number;
  /** Cumulative share including this row, 4 dp. */
  cumulative: number;
  abc: AbcClass;
  rank: number;
}

/** Validate thresholds (0 < a, 0 ≤ b, a + b ≤ 100); null when invalid. */
export function parseAbc(a?: string, b?: string): AbcThresholds | null {
  const x = {
    a: parsePercent(a, DEFAULT_ABC.a),
    b: parsePercent(b, DEFAULT_ABC.b),
  };
  return validAbc(x) ? x : null;
}

/** A percentage (0–100, up to 2 dp); `fallback` when blank, NaN when malformed. */
function parsePercent(s: string | undefined, fallback: number): number {
  if (s === undefined || s === '') return fallback;
  return /^\d{1,2}(\.\d{1,2})?$|^100$/.test(s) ? Number(s) : NaN;
}

/** 0 < a, 0 ≤ b and a + b ≤ 100 (NaN fails every comparison). */
function validAbc(x: AbcThresholds): boolean {
  if (!(x.a > 0) || !(x.b >= 0)) return false;
  return x.a + x.b <= 100;
}

/**
 * Rank rows by value (desc, then key asc) and class them. The base is the
 * sum of positive values; a row is A while the cumulative share before it
 * is under `a`, B while under `a + b`, else C.
 */
export function abcClassify<K extends string>(
  rows: ReadonlyArray<{ key: K; value: Prisma.Decimal.Value }>,
  t: AbcThresholds = DEFAULT_ABC,
): AbcRanked<K>[] {
  const sorted = rows
    .map((r) => ({ key: r.key, value: D(r.value) }))
    .sort(
      (x, y) =>
        y.value.comparedTo(x.value) ||
        (x.key < y.key ? -1 : x.key > y.key ? 1 : 0),
    );
  const total = sorted.reduce(
    (s, r) => (r.value.greaterThan(0) ? s.plus(r.value) : s),
    ZERO(),
  );
  const aCut = D(t.a).div(100);
  const bCut = D(t.a + t.b).div(100);
  let run = ZERO();
  return sorted.map((r, i) => {
    const positive = r.value.greaterThan(0);
    const before = total.isZero() ? D(1) : run.div(total);
    if (positive) run = run.plus(r.value);
    const abc: AbcClass = !positive
      ? 'C'
      : before.lessThan(aCut)
        ? 'A'
        : before.lessThan(bCut)
          ? 'B'
          : 'C';
    return {
      key: r.key,
      value: r.value,
      share: positive ? (ratio(r.value, total) ?? 0) : 0,
      cumulative: ratio(run, total) ?? 0,
      abc,
      rank: i + 1,
    };
  });
}

// ── GMROI ──────────────────────────────────────────────────────────────

export interface GmroiInput {
  revenue: Prisma.Decimal.Value;
  cogs: Prisma.Decimal.Value;
  openingValue: Prisma.Decimal.Value;
  closingValue: Prisma.Decimal.Value;
}

export interface GmroiResult {
  margin: Dec;
  /** margin ÷ revenue, 4 dp; null without revenue. */
  marginPct: number | null;
  averageInventory: Dec;
  /** margin ÷ average inventory at cost for the period, 4 dp; null without stock. */
  gmroi: number | null;
}

/** Gross margin and GMROI; average inventory = (opening + closing) ÷ 2. */
export function gmroi(x: GmroiInput): GmroiResult {
  const margin = D(x.revenue).minus(D(x.cogs));
  const opening = Prisma.Decimal.max(D(x.openingValue), 0);
  const closing = Prisma.Decimal.max(D(x.closingValue), 0);
  const averageInventory = r2(opening.plus(closing).div(2));
  return {
    margin: r2(margin),
    marginPct: ratio(margin, D(x.revenue)),
    averageInventory,
    gmroi: ratio(margin, opening.plus(closing).div(2)),
  };
}

/** A period GMROI scaled to a year (× 365 ÷ days), 4 dp. */
export function annualise(value: number | null, days: number): number | null {
  if (value === null || days <= 0) return null;
  return D(value)
    .times(365)
    .div(days)
    .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
}

// ── Size curve ─────────────────────────────────────────────────────────

/** A usual apparel ladder; anything else sorts numerically, then as found. */
const SIZE_LADDER = [
  'XXXS',
  '3XS',
  'XXS',
  '2XS',
  'XS',
  'S',
  'M',
  'L',
  'XL',
  'XXL',
  '2XL',
  'XXXL',
  '3XL',
  '4XL',
  '5XL',
  '6XL',
];

/**
 * Sort key for a size value: ladder sizes first in ladder order, then
 * numeric sizes ascending (`28`, `30`, `7Y`→7), then the rest by `fallback`
 * (the variants' own sort order) and name.
 */
export function sizeRank(
  value: string,
  fallback = 0,
): [number, number, string] {
  const v = value.trim().toUpperCase();
  const i = SIZE_LADDER.indexOf(v);
  if (i !== -1) return [0, i, v];
  const num = /^(\d+(?:\.\d+)?)/.exec(v);
  if (num) return [1, Number(num[1]), v];
  return [2, fallback, v];
}

export function compareSizes(
  a: { size: string; order?: number },
  b: { size: string; order?: number },
): number {
  const x = sizeRank(a.size, a.order ?? 0);
  const y = sizeRank(b.size, b.order ?? 0);
  return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0);
}

export interface SizeCurveInput {
  size: string;
  /** The variants' smallest sort order for this size (ties in the ladder). */
  order?: number;
  sold: Prisma.Decimal.Value;
  onHand: Prisma.Decimal.Value;
}

export interface SizeCurveRow {
  size: string;
  sold: number;
  onHand: number;
  /** Share of units sold, 4 dp; null when nothing sold. */
  soldShare: number | null;
  /** Share of units on hand (negative on-hand counts as 0), 4 dp. */
  stockShare: number | null;
  /** stockShare − soldShare in percentage points (2 dp): > 0 overstocked. */
  gapPts: number | null;
}

/** Shares of sold and on-hand units per size, sizes in ladder order. */
export function sizeCurve(rows: readonly SizeCurveInput[]): SizeCurveRow[] {
  const sorted = [...rows].sort(compareSizes);
  const soldTotal = sorted.reduce((t, r) => t.plus(D(r.sold)), ZERO());
  const stockTotal = sorted.reduce(
    (t, r) => t.plus(Prisma.Decimal.max(D(r.onHand), 0)),
    ZERO(),
  );
  return sorted.map((r) => {
    const soldShare = ratio(D(r.sold), soldTotal);
    const stockShare = ratio(Prisma.Decimal.max(D(r.onHand), 0), stockTotal);
    return {
      size: r.size,
      sold: D(r.sold).toNumber(),
      onHand: D(r.onHand).toNumber(),
      soldShare,
      stockShare,
      gapPts:
        soldShare === null || stockShare === null
          ? null
          : D(stockShare)
              .minus(soldShare)
              .times(100)
              .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
              .toNumber(),
    };
  });
}
