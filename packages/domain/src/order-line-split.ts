/**
 * CQ-8: cancel part of a line (1 of 4 naan) after the KOT.
 *
 * A partial void splits the line in two: the line keeps its id (the kitchen,
 * the KDS, the stock already posted against it and any later command all
 * name it) at the quantity left, and a new line (`splitFrom` = the original
 * id) carries the cancelled units. Both keep everything the line had (KOT
 * stamp and round, kitchen status, stock snapshot, options), so the cancelled
 * part reads as a void of a line the kitchen had. Shared by the API (under
 * the order's lock) and the offline reducer / hub, so a void replayed from a
 * device makes the same two lines, to the paisa.
 */

/** The money fields a split divides (server `OrderItem`, device `LocalOrderItem`). */
export interface SplittableLine {
  id: string;
  quantity: number;
  /** The gross line: unit price (item + options) × quantity. */
  totalPrice: number;
  lineDiscount?: {
    type: 'percentage' | 'fixed';
    value: number;
    amount?: number;
    /** CH-FX2: the fixed value as given, off that many units. */
    basis?: { value: number; quantity: number };
  };
  splitFrom?: string;
}

/** Why a partial quantity can't be cancelled, or null when it can. */
export function partialVoidProblem(lineQuantity: number, quantity: number): string | null {
  if (!Number.isInteger(quantity) || quantity < 1) return 'Cancel at least one';
  if (quantity >= lineQuantity)
    return `Only ${lineQuantity - 1} of ${lineQuantity} can be cancelled; cancel the whole line instead`;
  return null;
}

const paise = (rupees: number): number => Math.round(rupees * 100);

/** `paise × quantity / per`, rounded once, in rupees (CH-FX2's scaling). */
const scaled = (amount: number, quantity: number, per: number): number =>
  Math.round((paise(amount) * quantity) / per) / 100;

function splitDiscount(
  d: NonNullable<SplittableLine['lineDiscount']>,
  oldQuantity: number,
  keep: number,
  cancel: number,
): {
  kept: SplittableLine['lineDiscount'];
  part: SplittableLine['lineDiscount'];
} {
  // A percentage is the same share of each part; `amount` is re-worked by the re-price.
  if (d.type !== 'fixed') return { kept: { ...d }, part: { ...d } };
  const basis = d.basis && d.basis.quantity > 0 ? d.basis : { value: Number(d.value) || 0, quantity: oldQuantity };
  return {
    kept: { ...d, value: scaled(basis.value, keep, basis.quantity), basis },
    part: { ...d, value: scaled(basis.value, cancel, basis.quantity), basis },
  };
}

/**
 * Split `quantity` units off `line` as a new line `partId`. Returns the kept
 * line (same id, the rest) and the part (to be marked cancelled by the
 * caller). The two gross amounts add up to the original to the paisa; a
 * fixed line discount scales with each part (RX-20, CH-FX2).
 */
export function splitLineForVoid<T extends SplittableLine>(
  line: T,
  quantity: number,
  partId: string,
): { kept: T; part: T } {
  const problem = partialVoidProblem(line.quantity, quantity);
  if (problem) throw new RangeError(problem);
  const keep = line.quantity - quantity;
  const totalPaise = paise(Number(line.totalPrice) || 0);
  const unitPaise = Math.round(totalPaise / line.quantity);
  const keptPaise = unitPaise * keep;
  const kept: T = { ...line, quantity: keep, totalPrice: keptPaise / 100 };
  const part: T = {
    ...line,
    id: partId,
    quantity,
    totalPrice: (totalPaise - keptPaise) / 100,
    splitFrom: line.id,
  };
  if (line.lineDiscount) {
    const d = splitDiscount(line.lineDiscount, line.quantity, keep, quantity);
    kept.lineDiscount = d.kept;
    part.lineDiscount = d.part;
  }
  return { kept, part };
}

/**
 * The lines with `line` split in place: the kept line where it was, the
 * cancelled part right after it (the KDS and the bill read them together).
 */
export function withSplitLine<T extends SplittableLine>(lines: readonly T[], kept: T, part: T): T[] {
  return lines.flatMap((l) => (l.id === kept.id ? [kept, part] : [l]));
}
