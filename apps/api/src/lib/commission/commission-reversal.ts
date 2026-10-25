/**
 * RX-20 (retail-erp-plan §8 Q10): a return takes back the commission earned
 * on what came back. Pure, like the calculator: the returns transaction
 * loads the rows, calls this, and writes what it returns.
 *
 * Each earning row (one member, one order line) is reversed in proportion
 * to the units returned: after a return the line's cumulative reversal is
 * `earned × returned so far ÷ line quantity`, to the paisa, and the return
 * that takes the last units reverses whatever is left. So a line returned
 * piece by piece reverses exactly what it earned, never a paisa more.
 * Reversal rows carry negative `amount` and `basisAmount`.
 *
 * Rows written before RX-20 have no `orderLineId` and are never reversed.
 */

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** A `staff_commissions` row of the order, as far as a reversal is concerned. */
export interface CommissionRowForReversal {
  businessUserId: string;
  orderLineId: string | null;
  menuItemId: string | null;
  itemName: string;
  basisAmount: number;
  rateType: string;
  rateValue: number;
  amount: number;
  currency: string;
  source: string;
  /** Set on a reversal row (written by an earlier return). */
  salesReturnId: string | null;
}

/** One line of the return being written. */
export interface ReturnedLineForReversal {
  orderLineId: string;
  /** Units on the order line. */
  lineQuantity: number;
  /** Units gone back before this return. */
  quantityBefore: number;
  /** Units this return takes back. */
  quantity: number;
}

export interface CommissionReversal {
  businessUserId: string;
  orderLineId: string;
  menuItemId: string | null;
  itemName: string;
  /** Negative. */
  basisAmount: number;
  rateType: string;
  rateValue: number;
  /** Negative. */
  amount: number;
  currency: string;
  source: string;
}

export function commissionReversals(
  rows: readonly CommissionRowForReversal[],
  returned: readonly ReturnedLineForReversal[],
): CommissionReversal[] {
  const out: CommissionReversal[] = [];
  const key = (memberId: string, lineId: string) =>
    `${memberId}\u0000${lineId}`;
  const reversedSoFar = new Map<string, { amount: number; basis: number }>();
  for (const r of rows) {
    if (!r.salesReturnId || !r.orderLineId) continue;
    const k = key(r.businessUserId, r.orderLineId);
    const prev = reversedSoFar.get(k) ?? { amount: 0, basis: 0 };
    reversedSoFar.set(k, {
      amount: round2(prev.amount - Number(r.amount)),
      basis: round2(prev.basis - Number(r.basisAmount)),
    });
  }
  for (const line of returned) {
    if (!(line.lineQuantity > 0) || !(line.quantity > 0)) continue;
    const after = Math.min(
      line.lineQuantity,
      line.quantityBefore + line.quantity,
    );
    const share = after / line.lineQuantity;
    for (const e of rows) {
      if (e.salesReturnId || e.orderLineId !== line.orderLineId) continue;
      const earned = Number(e.amount);
      const basis = Number(e.basisAmount);
      const done = reversedSoFar.get(
        key(e.businessUserId, line.orderLineId),
      ) ?? {
        amount: 0,
        basis: 0,
      };
      const targetAmount =
        after >= line.lineQuantity ? earned : round2(earned * share);
      const targetBasis =
        after >= line.lineQuantity ? basis : round2(basis * share);
      const amount = round2(Math.max(0, targetAmount - done.amount));
      const basisBack = round2(Math.max(0, targetBasis - done.basis));
      if (amount <= 0 && basisBack <= 0) continue;
      out.push({
        businessUserId: e.businessUserId,
        orderLineId: line.orderLineId,
        menuItemId: e.menuItemId,
        itemName: e.itemName,
        basisAmount: -basisBack,
        rateType: e.rateType,
        rateValue: Number(e.rateValue),
        amount: -amount,
        currency: e.currency,
        source: e.source,
      });
    }
  }
  return out;
}
