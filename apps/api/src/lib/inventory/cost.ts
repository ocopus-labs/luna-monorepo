import { Prisma } from '@prisma/client';
import {
  dec,
  grossForYield,
  roundCost,
  roundMoney,
  ZERO,
  type Decimal,
  type DecimalLike,
} from './units';

/**
 * Cost arithmetic (inventory-brief §9.4, D10, BE-INV-09, BE-INV-15). Pure.
 */

/**
 * Weighted average cost after `qty` arrives at `unitCost` (₹ per base unit):
 * `(max(onHand,0) × oldAvg + qty × unitCost) ÷ (max(onHand,0) + qty)`, 6 dp.
 * Oversold stock (on hand < 0) is ignored, so the new average is the receipt
 * cost. A zero or negative quantity leaves the average alone.
 */
export function weightedAverageCost(
  onHand: DecimalLike,
  oldAvg: DecimalLike,
  qty: DecimalLike,
  unitCost: DecimalLike,
): Decimal {
  const q = dec(qty);
  if (q.lte(0)) return roundCost(oldAvg);
  const held = Prisma.Decimal.max(dec(onHand), ZERO);
  const total = held.add(q);
  return roundCost(
    held
      .mul(dec(oldAvg))
      .add(q.mul(dec(unitCost)))
      .div(total),
  );
}

/** Value of a signed ledger quantity at a unit cost, half-up to the paisa. */
export function movementValue(
  qtyBase: DecimalLike,
  unitCostBase: DecimalLike | null | undefined,
): Decimal {
  return roundMoney(dec(qtyBase).mul(dec(unitCostBase ?? 0)));
}

/** One recipe line as costing reads it. */
export interface CostLine {
  inventoryItemId: string;
  /** Net per portion, base units. */
  qtyBase: DecimalLike;
  /** Effective yield (line override, else the ingredient's). */
  yieldPct: DecimalLike;
  avgCostBase: DecimalLike;
}

/** Cost of one line per portion (gross by yield × average cost), unrounded. */
export function lineCost(line: CostLine): Decimal {
  return grossForYield(line.qtyBase, line.yieldPct).mul(dec(line.avgCostBase));
}

/** Food cost of a set of lines, rounded to the paisa once at the end. */
export function recipeCost(
  lines: readonly CostLine[],
  scale: DecimalLike = 1,
): Decimal {
  const raw = lines.reduce((sum, l) => sum.add(lineCost(l)), ZERO);
  return roundMoney(raw.mul(dec(scale)));
}

/** Food cost as a % of price (1 dp), or null without a price. */
export function foodCostPct(
  cost: DecimalLike,
  price: DecimalLike,
): Decimal | null {
  const p = dec(price);
  if (p.lte(0)) return null;
  return dec(cost)
    .mul(100)
    .div(p)
    .toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP);
}
