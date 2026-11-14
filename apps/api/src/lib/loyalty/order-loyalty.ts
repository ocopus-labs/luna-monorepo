// CQ-26 (CE-6): the points a bill earned and the balance right after, for
// its receipt (web, thermal, email). Points only: no customer data.
import type { Prisma } from '@prisma/client';

/** What a receipt prints about loyalty. */
export interface OrderLoyaltyLine {
  /** Every earn row on the order (the base earn and any promotion bonus). */
  pointsEarned: number;
  /** The customer's balance right after them (the last earn's stamp). */
  pointsBalance: number;
}

/** One `loyalty_transactions` earn row. */
export interface OrderEarnRow {
  points: number;
  balance: number;
}

/**
 * From the order's earn rows: null when it earned nothing, so a bill
 * without a customer or with the programme off prints no line. The balance
 * is the one stamped on the bill's last earn (earns only add, so the
 * highest stamp; rows written in one transaction can share a timestamp), so
 * a reprint next month still says what the bill said.
 */
export function orderLoyaltyFrom(
  rows: readonly OrderEarnRow[],
): OrderLoyaltyLine | null {
  const earned = rows.reduce((sum, r) => sum + Math.max(0, r.points), 0);
  if (earned <= 0) return null;
  return {
    pointsEarned: earned,
    pointsBalance: Math.max(0, ...rows.map((r) => r.balance)),
  };
}

/** The order's loyalty line, tenant-scoped. */
export async function orderLoyaltyLine(
  db: { loyaltyTransaction: Prisma.TransactionClient['loyaltyTransaction'] },
  businessId: string,
  orderId: string,
): Promise<OrderLoyaltyLine | null> {
  const rows = await db.loyaltyTransaction.findMany({
    where: { businessId, orderId, type: 'earn' },
    select: { points: true, balance: true },
  });
  return orderLoyaltyFrom(rows);
}

/**
 * The email receipt's loyalty line (numbers only), or nothing when the bill
 * earned no points.
 */
export function loyaltyEmailLine(
  loyalty: OrderLoyaltyLine | null | undefined,
): string {
  if (!loyalty || loyalty.pointsEarned <= 0) return '';
  const n = (v: number) => Math.trunc(v).toLocaleString('en-IN');
  return `<p data-loyalty>Points earned: <strong>${n(loyalty.pointsEarned)}</strong> &middot; Balance: <strong>${n(loyalty.pointsBalance)}</strong></p>`;
}
