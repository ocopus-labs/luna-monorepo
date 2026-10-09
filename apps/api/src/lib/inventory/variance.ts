import { Prisma } from '@prisma/client';
import { dec, roundQty, ZERO, type Decimal, type DecimalLike } from './units';
import { movementValue } from './cost';

/**
 * The tolerance and variance model (inventory-brief §9.1, D12, D20). Pure.
 *
 * - **Expected** on hand at a line's `countedAt` = on hand now − every
 *   movement after `countedAt`. A count taken during service is still right:
 *   sales after the moment the shelf was counted are not part of the gap.
 * - **Theoretical usage** since the last count = −Σ `sale` + `sale_reversal`
 *   rows after the item's previous count, up to `countedAt` (gross by yield:
 *   that's what the sale rows carry).
 * - **Band** = max(pct% × usage, absolute). A share of what was *used*, so a
 *   sack nobody touched has only the absolute band.
 * - **Within** = |variance| ≤ band.
 * - **Value** = variance × average cost, half-up to the paisa.
 */

/** A ledger row as the variance model reads it. */
export interface LedgerRowLite {
  kind: string;
  /** Signed, base units. */
  qtyBase: DecimalLike;
  performedAt: Date;
}

/** Kinds that make up theoretical (recipe) usage. */
export const USAGE_KINDS: readonly string[] = ['sale', 'sale_reversal'];

export interface CountLineInput {
  /** On hand now (under the item lock), base units. */
  stockNowBase: DecimalLike;
  /**
   * The item's ledger rows after `min(lastCountedAt, countedAt)`; rows before
   * that are ignored, so passing more is harmless.
   */
  rows: readonly LedgerRowLite[];
  countedAt: Date;
  /**
   * The item's previous count. Null (never counted): the first count is an
   * opening count, held to the absolute band only, so a year of sales can't
   * widen it.
   */
  lastCountedAt: Date | null;
  countedBase: DecimalLike;
  /** Decimal strings from `resolveTolerance`. */
  tolerancePct: DecimalLike;
  toleranceAbsBase: DecimalLike;
  avgCostBase: DecimalLike;
}

export interface CountLineResult {
  expectedBase: Decimal;
  usageBase: Decimal;
  bandBase: Decimal;
  varianceBase: Decimal;
  varianceValue: Decimal;
  withinTolerance: boolean;
}

/**
 * Corrections: they set stock to what a shelf held. One posted after this
 * line was counted (another count of the same item, a manual adjust) already
 * describes the same shelf, so it isn't backed out: otherwise two counts of
 * one item would correct it twice.
 */
export const CORRECTION_KINDS: readonly string[] = ['count_variance', 'adjust'];

/** On hand at `at`: now minus every movement (not correction) after it. */
export function expectedAt(
  stockNowBase: DecimalLike,
  rows: readonly LedgerRowLite[],
  at: Date,
): Decimal {
  const after = rows
    .filter((r) => r.performedAt.getTime() > at.getTime())
    .filter((r) => !CORRECTION_KINDS.includes(r.kind))
    .reduce((sum, r) => sum.add(dec(r.qtyBase)), ZERO);
  return roundQty(dec(stockNowBase).sub(after));
}

/** −Σ sale rows in (since, until]; negative only if returns exceed sales. */
export function theoreticalUsage(
  rows: readonly LedgerRowLite[],
  since: Date | null,
  until: Date,
): Decimal {
  const s = since?.getTime() ?? Number.NEGATIVE_INFINITY;
  const u = until.getTime();
  return roundQty(
    rows
      .filter((r) => USAGE_KINDS.includes(r.kind))
      .filter((r) => {
        const t = r.performedAt.getTime();
        return t > s && t <= u;
      })
      .reduce((sum, r) => sum.sub(dec(r.qtyBase)), ZERO),
  );
}

/** max(pct% × usage, absolute), 3 dp half-up. Usage below zero counts as 0. */
export function toleranceBand(
  usageBase: DecimalLike,
  tolerancePct: DecimalLike,
  toleranceAbsBase: DecimalLike,
): Decimal {
  const used = Prisma.Decimal.max(dec(usageBase), ZERO);
  const pctBand = used.mul(dec(tolerancePct)).div(100);
  return roundQty(Prisma.Decimal.max(pctBand, dec(toleranceAbsBase)));
}

export function isWithinTolerance(
  varianceBase: DecimalLike,
  bandBase: DecimalLike,
): boolean {
  return dec(varianceBase).abs().lte(dec(bandBase));
}

export function evaluateCountLine(input: CountLineInput): CountLineResult {
  const expectedBase = expectedAt(
    input.stockNowBase,
    input.rows,
    input.countedAt,
  );
  // A previous count after this line was counted leaves no window.
  const since =
    input.lastCountedAt && input.lastCountedAt > input.countedAt
      ? input.countedAt
      : input.lastCountedAt;
  const usageBase = since
    ? theoreticalUsage(input.rows, since, input.countedAt)
    : ZERO;
  const bandBase = toleranceBand(
    usageBase,
    input.tolerancePct,
    input.toleranceAbsBase,
  );
  const varianceBase = roundQty(dec(input.countedBase).sub(expectedBase));
  return {
    expectedBase,
    usageBase,
    bandBase,
    varianceBase,
    varianceValue: movementValue(varianceBase, input.avgCostBase),
    withinTolerance: isWithinTolerance(varianceBase, bandBase),
  };
}

/** Variance as a % of usage (1 dp), or null with no usage. */
export function variancePctOfUsage(
  varianceBase: DecimalLike,
  usageBase: DecimalLike,
): Decimal | null {
  const u = dec(usageBase);
  if (u.lte(0)) return null;
  return dec(varianceBase)
    .mul(100)
    .div(u)
    .toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP);
}

/** a ÷ b as a % (2 dp), or null when b ≤ 0. */
export function pctOf(a: DecimalLike, b: DecimalLike): Decimal | null {
  const d = dec(b);
  if (d.lte(0)) return null;
  return dec(a)
    .mul(100)
    .div(d)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}
