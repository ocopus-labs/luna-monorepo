import { Prisma } from '@prisma/client';
import {
  dec,
  grossForYield,
  roundCost,
  roundQty,
  ZERO,
  type Decimal,
  type DecimalLike,
} from './units';

/**
 * Prep production (inventory-brief §5.8, §9.3 E, D15, D18). Pure.
 *
 * A prep item's recipe makes `yieldBase` of it per batch. Producing `batches`
 * takes each line's gross quantity (net ÷ yield) × batches from stock and
 * puts the **actual** yield on the shelf, costed at what the ingredients cost
 * ÷ what actually came out, so the dishes using it carry the real cost.
 */

export interface PrepLineInput {
  inventoryItemId: string;
  /** Net per batch, base units. */
  qtyBase: DecimalLike;
  /** Effective yield % of the ingredient (line override, else the item's). */
  yieldPct: DecimalLike;
}

export interface PrepLineOut {
  inventoryItemId: string;
  /** Gross taken from stock for the whole production, base units, 3 dp. */
  grossBase: Decimal;
}

/** Ingredients a production takes, gross by yield, rounded per row. */
export function productionLines(
  lines: readonly PrepLineInput[],
  batches: DecimalLike,
): PrepLineOut[] {
  const b = dec(batches);
  return lines.map((l) => ({
    inventoryItemId: l.inventoryItemId,
    grossBase: roundQty(grossForYield(l.qtyBase, l.yieldPct).mul(b)),
  }));
}

/** Planned yield of `batches`, base units, 3 dp. */
export function plannedYield(
  yieldBase: DecimalLike,
  batches: DecimalLike,
): Decimal {
  return roundQty(dec(yieldBase).mul(dec(batches)));
}

/** (actual − planned) ÷ planned × 100, 2 dp half-up. */
export function yieldVariancePct(
  plannedBase: DecimalLike,
  actualBase: DecimalLike,
): Decimal {
  const p = dec(plannedBase);
  if (p.lte(0)) return ZERO;
  return dec(actualBase)
    .sub(p)
    .mul(100)
    .div(p)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/** Outside ±tolerance % of planned: a note is required. */
export function yieldNeedsNote(
  plannedBase: DecimalLike,
  actualBase: DecimalLike,
  tolerancePct: DecimalLike,
): boolean {
  const p = dec(plannedBase);
  if (p.lte(0)) return false;
  const exact = dec(actualBase).sub(p).mul(100).div(p).abs();
  return exact.gt(dec(tolerancePct));
}

/** ₹ per base unit of the made prep item: ingredients value ÷ actual yield. */
export function producedUnitCost(
  ingredientsValue: DecimalLike,
  actualBase: DecimalLike,
): Decimal {
  const a = dec(actualBase);
  if (a.lte(0)) return ZERO;
  return roundCost(dec(ingredientsValue).div(a));
}
