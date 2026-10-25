import {
  dec,
  movementValue,
  roundMoney,
  roundQty,
  ZERO,
  type Decimal,
  type DecimalLike,
} from 'src/lib/inventory';

/**
 * The money of a stock transfer (RX-09). Pure: every ₹ the transfer stores
 * is computed here from quantities and the cost the source's ledger posted,
 * never from a client figure.
 *
 * - A line's dispatched value is the `transfer_out` row's own value
 *   (`movementValue(qty, unitCost)`, half-up to the paisa per row), so the
 *   challan value equals the source ledger to the paisa.
 * - What arrives is valued at the same unit cost (`transfer_in` posts at
 *   it), so a line nets to zero across the two outlets:
 *   sent = received good + damaged + short − excess, each valued per row.
 * - Damaged pieces are recorded and valued but never enter the
 *   destination's stock; short and excess are recorded and valued on close.
 *   Nothing is written off automatically (retail-plan §6 Q8).
 */

export interface LineDiscrepancyInput {
  sentBase: DecimalLike;
  receivedBase: DecimalLike;
  damagedBase: DecimalLike;
  unitCostBase: DecimalLike;
}

export interface LineDiscrepancy {
  shortBase: Decimal;
  excessBase: Decimal;
  damagedBase: Decimal;
  receivedValue: Decimal;
  shortValue: Decimal;
  excessValue: Decimal;
  damagedValue: Decimal;
}

/** Short / excess / damaged of one line against what was dispatched. */
export function lineDiscrepancy(input: LineDiscrepancyInput): LineDiscrepancy {
  const sent = roundQty(dec(input.sentBase));
  const received = roundQty(dec(input.receivedBase));
  const damaged = roundQty(dec(input.damagedBase));
  const cost = dec(input.unitCostBase);
  const accounted = received.plus(damaged);
  const shortBase = accounted.lt(sent) ? sent.minus(accounted) : ZERO;
  const excessBase = accounted.gt(sent) ? accounted.minus(sent) : ZERO;
  return {
    shortBase,
    excessBase,
    damagedBase: damaged,
    receivedValue: movementValue(received, cost).abs(),
    shortValue: movementValue(shortBase, cost).abs(),
    excessValue: movementValue(excessBase, cost).abs(),
    damagedValue: movementValue(damaged, cost).abs(),
  };
}

/** Whether every line is fully accounted for (received + damaged ≥ sent). */
export function allLinesAccounted(
  lines: ReadonlyArray<{
    sentBase: DecimalLike;
    receivedBase: DecimalLike;
    damagedBase: DecimalLike;
  }>,
): boolean {
  return lines.every((l) =>
    roundQty(dec(l.receivedBase))
      .plus(roundQty(dec(l.damagedBase)))
      .gte(roundQty(dec(l.sentBase))),
  );
}

/** Σ of paisa values (each already rounded per row). */
export function sumMoney(values: ReadonlyArray<DecimalLike>): Decimal {
  return roundMoney(values.reduce<Decimal>((s, v) => s.plus(dec(v)), ZERO));
}

/**
 * A quantity a client sent, in base units: finite, at most 3 decimals after
 * rounding, and within `[min, 10^11)`. Null when it is not a usable number.
 */
export function parseQtyBase(
  value: unknown,
  { allowZero }: { allowZero: boolean },
): Decimal | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n)) return null;
  const q = roundQty(dec(n));
  if (q.isNegative()) return null;
  if (!allowZero && q.isZero()) return null;
  if (q.gte(1e11)) return null;
  return q;
}

export interface SettleLineInput extends LineDiscrepancyInput {
  /** What the source ledger valued the line at (its `transfer_out` row). */
  valueSent: DecimalLike;
  /** What the destination ledger valued it at (Σ its `transfer_in` rows). */
  valueReceived: DecimalLike;
}

export interface SettledLine extends LineDiscrepancy {
  /**
   * The paisa left over from per-row rounding, so that for every line
   * `valueSent = valueReceived + damaged + short − excess + rounding` holds
   * exactly. It is absorbed into short, else damaged, else excess when that
   * keeps the value ≥ 0; only what remains is reported here (signed).
   */
  roundingValue: Decimal;
}

/**
 * A line on close: its discrepancies, valued, with the rounding remainder
 * placed so that the source's challan value and the destination's values
 * reconcile to the paisa (the inter-branch account clears).
 */
export function settleLine(input: SettleLineInput): SettledLine {
  const d = lineDiscrepancy(input);
  const sent = roundMoney(dec(input.valueSent));
  const received = roundMoney(dec(input.valueReceived));
  let short = d.shortValue;
  let damaged = d.damagedValue;
  let excess = d.excessValue;
  let rest = sent.minus(received).minus(damaged).minus(short).plus(excess);
  if (!rest.isZero() && d.shortBase.gt(0) && short.plus(rest).gte(0)) {
    short = short.plus(rest);
    rest = ZERO;
  }
  if (!rest.isZero() && d.damagedBase.gt(0) && damaged.plus(rest).gte(0)) {
    damaged = damaged.plus(rest);
    rest = ZERO;
  }
  if (!rest.isZero() && d.excessBase.gt(0) && excess.minus(rest).gte(0)) {
    excess = excess.minus(rest);
    rest = ZERO;
  }
  return {
    ...d,
    receivedValue: received,
    shortValue: short,
    damagedValue: damaged,
    excessValue: excess,
    roundingValue: rest,
  };
}
