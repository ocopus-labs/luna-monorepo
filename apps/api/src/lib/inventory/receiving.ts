import { Prisma } from '@prisma/client';
import type { ReceiveVerdict } from '@ocopus/domain';
import { dec, ZERO, type Decimal, type DecimalLike } from './units';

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
