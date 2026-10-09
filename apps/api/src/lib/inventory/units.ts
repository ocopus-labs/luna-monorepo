import { UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BASE_UNITS,
  STANDARD_UNITS,
  type BaseUnit,
  type StockStatus,
} from '@ocopus/domain';

/**
 * Units and Decimal arithmetic for the stock path (inventory-brief §6, §9.5,
 * BE-INV-03, BE-INV-05). Pure: no Nest DI, no database.
 *
 * Every quantity is stored in the item's base unit (g, ml, pc) as
 * Decimal(14,3); unit costs are per base unit as Decimal(14,6); values are
 * Decimal(14,2), rounded half-up per ledger row. Nothing on this path goes
 * through a JavaScript number.
 */

export type Decimal = Prisma.Decimal;
export type DecimalLike = Prisma.Decimal | string | number;

const ROUND_HALF_UP = Prisma.Decimal.ROUND_HALF_UP;

export function dec(v: DecimalLike | null | undefined): Decimal {
  if (v === null || v === undefined || v === '') return new Prisma.Decimal(0);
  if (v instanceof Prisma.Decimal) return v;
  // A number is only accepted at the edge (DTOs); its decimal string is exact
  // for the 3 dp a quantity carries.
  return new Prisma.Decimal(typeof v === 'number' ? String(v) : v);
}

export const ZERO = new Prisma.Decimal(0);

/** Quantities: 0.001 base unit, half-up (§9.5). */
export function roundQty(v: DecimalLike): Decimal {
  return dec(v).toDecimalPlaces(3, ROUND_HALF_UP);
}

/** Unit costs: 6 dp per base unit. */
export function roundCost(v: DecimalLike): Decimal {
  return dec(v).toDecimalPlaces(6, ROUND_HALF_UP);
}

/** Values: to the paisa, half-up per row. */
/** A supplier price per purchase unit: 4 dp half-up (₹0.0425 per g). */
export function roundPrice(v: DecimalLike): Decimal {
  return dec(v).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
}

export function roundMoney(v: DecimalLike): Decimal {
  return dec(v).toDecimalPlaces(2, ROUND_HALF_UP);
}

export function isBaseUnit(v: unknown): v is BaseUnit {
  return typeof v === 'string' && (BASE_UNITS as readonly string[]).includes(v);
}

/** A custom unit of one item ("Bag" = 25000 g). */
export interface CustomUnit {
  name: string;
  factorBase: DecimalLike;
}

/**
 * Base units in one `unit` of an item whose base is `baseUnit`, or null when
 * the unit is outside the item's family and isn't one of its custom units.
 * Standard units match case-insensitively; custom units by name, case-
 * insensitively ("bag" = "Bag").
 */
export function unitFactor(
  unit: string,
  baseUnit: BaseUnit,
  customUnits: readonly CustomUnit[] = [],
): Decimal | null {
  const key = unit.trim().toLowerCase();
  const custom = customUnits.find((u) => u.name.trim().toLowerCase() === key);
  if (custom) return dec(custom.factorBase);
  const std = STANDARD_UNITS[key];
  if (std && std.base === baseUnit) return dec(std.factor);
  return null;
}

export function unitIncompatible(
  unit: string,
  baseUnit: string,
  details: Record<string, unknown> = {},
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'UNIT_INCOMPATIBLE',
    message: `"${unit}" can't measure an item stocked in ${baseUnit}. Use a ${baseUnit === 'g' ? 'weight' : baseUnit === 'ml' ? 'volume' : 'count'} unit or one of the item's own units.`,
    details: { unit, baseUnit, ...details },
  });
}

/** `qty` in `unit` → base units (3 dp). Throws 422 UNIT_INCOMPATIBLE. */
export function toBase(
  qty: DecimalLike,
  unit: string,
  baseUnit: BaseUnit,
  customUnits: readonly CustomUnit[] = [],
  details: Record<string, unknown> = {},
): Decimal {
  const factor = unitFactor(unit, baseUnit, customUnits);
  if (!factor) throw unitIncompatible(unit, baseUnit, details);
  return roundQty(dec(qty).mul(factor));
}

/** Base units → `unit` (exact; callers round for display). */
export function fromBase(
  qtyBase: DecimalLike,
  unit: string,
  baseUnit: BaseUnit,
  customUnits: readonly CustomUnit[] = [],
): Decimal {
  const factor = unitFactor(unit, baseUnit, customUnits);
  if (!factor) throw unitIncompatible(unit, baseUnit);
  return dec(qtyBase).div(factor);
}

/**
 * Gross quantity drawn from stock for a net (usable) quantity at a yield:
 * 100 g usable at 90 % → 111.111 g from stock. Not rounded: callers round
 * once per ledger row.
 */
export function grossForYield(
  net: DecimalLike,
  yieldPct: DecimalLike | null | undefined,
): Decimal {
  const y = dec(yieldPct ?? 100);
  if (y.lte(0) || y.gte(100)) return dec(net);
  return dec(net).mul(100).div(y);
}

/**
 * Stock status from on hand vs par (BE-INV-10: derived, never set by a
 * client). Negative on hand is `count_needed`; the stored `status` column
 * keeps the legacy three values, so it stores `out_of_stock` for it.
 */
export function stockStatusOf(
  stockBase: DecimalLike,
  parBase: DecimalLike,
): StockStatus {
  const s = dec(stockBase);
  if (s.lt(0)) return 'count_needed';
  if (s.eq(0)) return 'out_of_stock';
  if (s.lte(dec(parBase))) return 'low_stock';
  return 'in_stock';
}

/** The legacy `inventory_items.status` value for a stock status. */
export function storedStatusOf(status: StockStatus): string {
  return status === 'count_needed' ? 'out_of_stock' : status;
}
