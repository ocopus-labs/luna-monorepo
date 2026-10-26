import { Prisma } from '@prisma/client';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';
import type { ReplenishMode } from '@ocopus/domain';

/**
 * RX-47 replenishment arithmetic, pure and in base units (pc/g/ml) with
 * Decimal throughout. `ReplenishmentService` loads the rows; the rules are
 * in `@ocopus/domain` `replenishment.ts`.
 */

export interface RuleLevelsInput {
  mode: ReplenishMode;
  /** Base units. Fixed: the reorder point. Velocity: safety stock. */
  reorderPointBase: Decimal;
  /** Base units, or null. Fixed mode only. */
  maxLevelBase: Decimal | null;
  /** Base units a day (velocity mode). */
  dailyDemandBase: Decimal;
  leadTimeDays: number;
  coverDays: number;
}

export interface RuleLevels {
  min: Decimal;
  max: Decimal | null;
}

/**
 * min / max for a rule. Velocity: min = safety + daily × lead time, max =
 * min + daily × cover (never null). Fixed: the stored point and max.
 */
export function ruleLevels(r: RuleLevelsInput): RuleLevels {
  if (r.mode === 'velocity') {
    const min = r.reorderPointBase.add(r.dailyDemandBase.mul(r.leadTimeDays));
    return { min, max: min.add(r.dailyDemandBase.mul(r.coverDays)) };
  }
  return { min: r.reorderPointBase, max: r.maxLevelBase };
}

export interface PositionInput {
  onHand: Decimal;
  onOrder: Decimal;
  inbound: Decimal;
  /** Already promised to other branches (requested / approved transfers out). */
  committed: Decimal;
}

/** What the outlet will have without a new order: on hand + coming − promised. */
export function stockPosition(p: PositionInput): Decimal {
  return p.onHand.add(p.onOrder).add(p.inbound).sub(p.committed);
}

/**
 * The quantity to order (base units, before unit rounding), or zero when the
 * position is above min. At or below min: up to max (at least the minimum
 * order `reorderQtyBase`), or `reorderQtyBase` with no max.
 */
export function suggestedBaseQty(
  position: Decimal,
  levels: RuleLevels,
  reorderQtyBase: Decimal,
): Decimal {
  if (position.gt(levels.min)) return ZERO;
  if (levels.max) {
    const upTo = levels.max.sub(position);
    return upTo.gt(reorderQtyBase) ? upTo : reorderQtyBase;
  }
  return reorderQtyBase.gt(ZERO) ? reorderQtyBase : ZERO;
}

/**
 * A base quantity in the display unit (factor = base units per display
 * unit), rounded **up**: to whole units when the display unit counts pieces,
 * else to 3 dp. Never below zero.
 */
export function toDisplayQtyUp(
  base: Decimal,
  factor: Decimal,
  wholeUnits: boolean,
): Decimal {
  if (base.lte(ZERO) || factor.lte(ZERO)) return ZERO;
  const raw = base.div(factor);
  return wholeUnits
    ? raw.toDecimalPlaces(0, Prisma.Decimal.ROUND_CEIL)
    : raw.toDecimalPlaces(3, Prisma.Decimal.ROUND_CEIL);
}

/** Demand a day over a window: net outflow / days, never negative. */
export function dailyDemand(netOutflowBase: Decimal, days: number): Decimal {
  if (days <= 0 || netOutflowBase.lte(ZERO)) return ZERO;
  return netOutflowBase.div(days);
}

/** Open quantity of a PO line in base units (ordered − received, ≥ 0). */
export function openPoQtyBase(
  qtyBase: Decimal,
  receivedBase: Decimal,
): Decimal {
  const open = qtyBase.sub(receivedBase);
  return open.gt(ZERO) ? open : ZERO;
}

/**
 * What an inbound transfer line still brings: everything asked while it
 * hasn't left (requested / approved), else what was sent less what was
 * received or found damaged.
 */
export function inboundTransferQtyBase(line: {
  status: string;
  qtyRequestedBase: Decimal;
  qtySentBase: Decimal | null;
  qtyReceivedBase: Decimal;
  qtyDamagedBase: Decimal;
}): Decimal {
  if (line.status === 'requested' || line.status === 'approved') {
    return line.qtyRequestedBase;
  }
  if (line.status === 'in_transit' || line.status === 'partially_received') {
    const left = dec(line.qtySentBase ?? 0)
      .sub(line.qtyReceivedBase)
      .sub(line.qtyDamagedBase);
    return left.gt(ZERO) ? left : ZERO;
  }
  return ZERO;
}
