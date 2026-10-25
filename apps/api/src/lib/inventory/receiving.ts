import { Prisma } from '@prisma/client';
import type { LandedCostBasis, ReceiveVerdict } from '@ocopus/domain';
import {
  dec,
  roundCost,
  roundPrice,
  ZERO,
  type Decimal,
  type DecimalLike,
} from './units';

/**
 * Receiving tolerance (inventory-brief §5.7, §9.3 C, D14, BE-INV-14). Pure.
 *
 * A line is judged on its **cumulative** received quantity against what was
 * ordered, so two part deliveries of 5 kg against 10 kg close the line on the
 * second one just as one delivery of 10 kg would.
 *
 * - |variance| ≤ tolerance → `within`: the line closes as received.
 * - short beyond tolerance → `short_open` (stays open for the rest), or
 *   `short_closed` when the caller closes it short (a reason is required).
 * - over beyond tolerance, up to the over limit → `over` (a reason is required).
 * - over beyond the over limit → refused (`overLimit: true`).
 *
 * Count items (base `pc`) are exact: their tolerance is 0, so one missing can
 * never close a line by itself. With enforcement off a line closes only when
 * the full quantity arrives (or is closed short) and over-deliveries have no
 * cap; they still need a reason.
 */

export interface ReceivingRules {
  enforced: boolean;
  /** ± % that closes a weighed line. */
  tolerancePct: DecimalLike;
  /** Max over-delivery, %. */
  overMaxPct: DecimalLike;
}

export interface ReceiveLineInput {
  /** Ordered, base units (> 0). */
  orderedBase: DecimalLike;
  /** Received before this receive, base units. */
  receivedBeforeBase: DecimalLike;
  /** Arriving now, base units (≥ 0). */
  qtyBase: DecimalLike;
  /** The item's base unit: `pc` lines are exact. */
  baseUnit: string;
  /** The caller asked to close the line short if it ends up short. */
  closeShort?: boolean;
}

export interface ReceiveLineVerdict {
  verdict: ReceiveVerdict;
  /** The line is done after this receive. */
  closes: boolean;
  /** (received total − ordered) ÷ ordered × 100, 2 dp half-up. */
  variancePct: Decimal;
  receivedTotalBase: Decimal;
  /** A reason code is required (over, or closed short). */
  needsReason: boolean;
  /** Over the over-delivery limit: refuse it. */
  overLimit: boolean;
  /** The tolerance applied, %. */
  tolerancePct: Decimal;
}

const PCT_DP = 2;

/** Signed % of `ordered` that `total` is off by, 2 dp half-up. */
export function receiveVariancePct(
  orderedBase: DecimalLike,
  totalBase: DecimalLike,
): Decimal {
  const ordered = dec(orderedBase);
  if (ordered.lte(0)) return ZERO;
  return dec(totalBase)
    .sub(ordered)
    .mul(100)
    .div(ordered)
    .toDecimalPlaces(PCT_DP, Prisma.Decimal.ROUND_HALF_UP);
}

export function receiveVerdict(
  input: ReceiveLineInput,
  rules: ReceivingRules,
): ReceiveLineVerdict {
  const ordered = dec(input.orderedBase);
  const total = dec(input.receivedBeforeBase).add(dec(input.qtyBase));
  // Judge on the exact ratio; report it rounded.
  const exactPct = ordered.gt(0)
    ? total.sub(ordered).mul(100).div(ordered)
    : ZERO;
  const variancePct = receiveVariancePct(ordered, total);
  const tol =
    !rules.enforced || input.baseUnit === 'pc' ? ZERO : dec(rules.tolerancePct);
  const overMax = dec(rules.overMaxPct);

  const base = { variancePct, receivedTotalBase: total, tolerancePct: tol };
  if (exactPct.abs().lte(tol)) {
    return {
      ...base,
      verdict: 'within',
      closes: true,
      needsReason: false,
      overLimit: false,
    };
  }
  if (exactPct.gt(0)) {
    return {
      ...base,
      verdict: 'over',
      closes: true,
      needsReason: true,
      overLimit: rules.enforced && exactPct.gt(overMax),
    };
  }
  if (input.closeShort) {
    return {
      ...base,
      verdict: 'short_closed',
      closes: true,
      needsReason: true,
      overLimit: false,
    };
  }
  return {
    ...base,
    verdict: 'short_open',
    closes: false,
    needsReason: false,
    overLimit: false,
  };
}

// ── GRN v2 (RX-04): landed cost and the receipt-cost guard ─────────────

export interface LandedLineInput {
  /** qty × invoice price, ₹ (2 dp). */
  value: DecimalLike;
  /** Good quantity received, in the line's purchase unit. */
  qty: DecimalLike;
}

/**
 * Spread `charges` (₹, freight + other) over the lines that carry stock, by
 * value or by quantity, to the paisa, so the shares **sum to the charges
 * exactly** (largest remainder: each line gets its floor in paise, the
 * paise left over go one each to the largest remainders, ties to the
 * earlier line). Pure.
 *
 * A line with no weight gets nothing. By value with every value zero (free
 * goods) falls back to quantity. Returns all zeros when there are no
 * charges; `null` when there are charges but no line can carry them (the
 * caller refuses: `GRN_LANDED_NO_LINES`).
 */
export function allocateLandedCost(
  lines: readonly LandedLineInput[],
  charges: DecimalLike,
  basis: LandedCostBasis,
): Decimal[] | null {
  const total = dec(charges);
  if (total.lte(0)) return lines.map(() => ZERO);
  const qtyWeights = lines.map((l) => Prisma.Decimal.max(dec(l.qty), ZERO));
  let weights =
    basis === 'value'
      ? lines.map((l, i) =>
          qtyWeights[i].gt(0) ? Prisma.Decimal.max(dec(l.value), ZERO) : ZERO,
        )
      : qtyWeights;
  let sum = weights.reduce((s, w) => s.add(w), ZERO);
  if (sum.isZero() && basis === 'value') {
    weights = qtyWeights;
    sum = weights.reduce((s, w) => s.add(w), ZERO);
  }
  if (sum.isZero()) return null;

  const paise = total.mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  const exact = weights.map((w) => paise.mul(w).div(sum));
  const floors = exact.map((e) => e.floor());
  let left = paise.sub(floors.reduce((s, f) => s.add(f), ZERO)).toNumber();
  const order = exact
    .map((e, i) => ({ i, rem: e.sub(floors[i]) }))
    .filter(({ i }) => weights[i].gt(0))
    .sort((a, b) => b.rem.comparedTo(a.rem) || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i] = floors[i].add(1);
    left -= 1;
  }
  // Division at 20 significant digits can, at extreme sizes, round a share
  // up to the next paisa: take any excess back from the smallest remainders.
  for (const { i } of [...order].reverse()) {
    if (left >= 0) break;
    if (floors[i].lte(0)) continue;
    floors[i] = floors[i].sub(1);
    left += 1;
  }
  const shares = floors.map((f) => f.div(100));
  if (!shares.reduce((s, x) => s.add(x), ZERO).eq(paise.div(100))) {
    throw new Error('landed cost allocation did not sum to the charges');
  }
  return shares;
}

/**
 * The cost per base unit the weighted average learns for a received line:
 * (value + its landed share) ÷ base quantity, 6 dp half-up. Zero quantity
 * (nothing stocked) → 0.
 */
export function landedUnitCostBase(
  value: DecimalLike,
  landed: DecimalLike,
  qtyBase: DecimalLike,
): Decimal {
  const q = dec(qtyBase);
  if (q.lte(0)) return ZERO;
  return roundCost(dec(value).add(dec(landed)).div(q));
}

/**
 * The most a receipt may bill per purchase unit on a line of an
 * owner-approved PO without an owner's override (RX-04): the approved price
 * plus `tolerancePct`, 4 dp half-up (the price scale).
 */
export function receiptCostCeilingOf(
  poPrice: DecimalLike,
  tolerancePct: DecimalLike,
): Decimal {
  return roundPrice(dec(poPrice).mul(dec(tolerancePct).div(100).add(1)));
}

/** Whether `unitCost` is above the receipt-cost ceiling of `poPrice`. */
export function exceedsReceiptCost(
  unitCost: DecimalLike,
  poPrice: DecimalLike,
  tolerancePct: DecimalLike,
): boolean {
  return dec(unitCost).gt(receiptCostCeilingOf(poPrice, tolerancePct));
}
