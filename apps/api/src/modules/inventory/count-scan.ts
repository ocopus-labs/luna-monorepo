import { dec, ZERO, type Decimal } from 'src/lib/inventory';

/**
 * Scan stock audit (RX-12, retail-erp-plan §6 lane S): the pure parts. The
 * service loads and locks the rows; these decide the numbers.
 *
 * A count line's counted figure is the typed entry (`countedEntry`, as before
 * RX-12) **plus** the line's scans (`scannedBase`, Σ every zone and device).
 * The invariant `countedBase = typed + scannedBase` lets a scan move the
 * figure without converting the typed units again: typed = countedBase −
 * scannedBase. A line with neither a typed entry nor any scans is "not
 * counted" (null: left out of the post, never zero; D20).
 *
 * Movements during the count are reconciled, not frozen: the expected figure
 * is taken at the line's `countedAt` (D20), and every scan (and typed change)
 * moves `countedAt` to now, so the line is judged against the ledger at its
 * last touch. A sale before that lowers expected; one after it is applied to
 * the shelf by the post (stock moves by counted − expected-at-countedAt, not
 * to an absolute figure). The residual case: a unit scanned in one zone and
 * sold before the item's last scan elsewhere reads as one over. Count a zone
 * while it isn't selling, or post soon after.
 */

/** The typed part of a line: null when nothing was typed. */
export function typedPartOf(line: {
  countedBase: Decimal | string | null;
  countedEntry: unknown;
  scannedBase: Decimal | string | null;
}): Decimal | null {
  const typed =
    Array.isArray(line.countedEntry) && line.countedEntry.length > 0;
  if (!typed || line.countedBase == null) return null;
  const part = dec(line.countedBase).sub(dec(line.scannedBase ?? 0));
  return part.isNegative() ? ZERO : part;
}

/**
 * The counted figure from a typed part and the scans: null when there is
 * neither (not counted).
 */
export function countedFrom(
  typed: Decimal | null,
  scannedBase: Decimal,
): Decimal | null {
  if (typed === null && scannedBase.isZero()) return null;
  return (typed ?? ZERO).add(scannedBase);
}

/**
 * A take-back may not remove more than this zone's scans of the item hold
 * (another zone's units are someone else's shelf). Returns the zone total
 * after the scan, or null when it would go below zero.
 */
export function zoneAfter(
  zoneScanned: Decimal,
  qtyBase: Decimal,
): Decimal | null {
  const next = zoneScanned.add(qtyBase);
  return next.isNegative() ? null : next;
}

/**
 * The gross variance value of a count: Σ |line value|. The approval
 * threshold judges this, not the net, so a shortage can't hide behind a
 * surplus of something else.
 */
export function grossVarianceValue(
  values: ReadonlyArray<Decimal | string | null | undefined>,
): Decimal {
  return values.reduce<Decimal>(
    (sum, v) => (v == null ? sum : sum.add(dec(v).abs())),
    ZERO,
  );
}

/** Above the business's threshold (0 = off) a count is the owner's to post. */
export function needsOwnerApproval(gross: Decimal, threshold: number): boolean {
  return threshold > 0 && gross.gt(dec(threshold));
}

/** The pieces one scan is in the item's base unit: null = can't tell. */
export function scanFactorBase(item: {
  baseUnit: string;
  units: ReadonlyArray<{
    factorBase: Decimal | string;
    isCountDefault: boolean;
  }>;
}): Decimal | null {
  if (item.baseUnit === 'pc') return dec(1);
  const unit = item.units.find((u) => u.isCountDefault);
  return unit ? dec(unit.factorBase) : null;
}

/** Whether a replayed scan body is the one first sent under its key. */
export function sameScan(
  prior: {
    code: string | null;
    inventoryItemId: string;
    qty: number;
    zone: string;
  },
  next: {
    code: string | null;
    inventoryItemId: string | null;
    qty: number;
    zone: string;
  },
): boolean {
  if (prior.zone !== next.zone) return false;
  if (prior.qty !== next.qty) return false;
  if (next.code !== null) return prior.code === next.code;
  return prior.code === null && prior.inventoryItemId === next.inventoryItemId;
}
