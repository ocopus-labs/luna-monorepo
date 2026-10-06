import { Prisma } from '@prisma/client';
import { roundMoney } from './order-payment.util';

/**
 * Revenue = what the customer was invoiced on a settled order, less the
 * credit notes issued against it.
 *
 *  - Orders count when fully paid: `paid` and `partially_refunded`. A fully
 *    `refunded` order nets to zero and is left out.
 *  - Only COMPLETED refunds count (a gateway refund is `pending` until the
 *    gateway confirms it, and may end `failed`).
 *  - A refund reduces revenue by its credit-note value: not the part that
 *    returned a gateway surplus or an order-level over-payment — the invoice
 *    total already reflects those. Rows written before `creditNoteAmount`
 *    existed count in full.
 */
// Statuses whose orders were invoiced (GST) — refunded ones get credit notes —
// and those that count as revenue, from @ocopus/domain.
import {
  REVENUE_PAYMENT_STATUSES,
  INVOICED_PAYMENT_STATUSES,
} from '@ocopus/domain';
export { REVENUE_PAYMENT_STATUSES, INVOICED_PAYMENT_STATUSES };

export interface RefundForReporting {
  amount: unknown;
  creditNoteAmount?: unknown;
  payment: { orderId: string };
}

/** Credit-note value of a completed refund (full amount on legacy rows). */
export function creditNoteValue(refund: {
  amount: unknown;
  creditNoteAmount?: unknown;
}): number {
  const cn = refund.creditNoteAmount;
  return roundMoney(
    cn === null || cn === undefined ? Number(refund.amount) : Number(cn),
  );
}

/** Net revenue per order id: invoice total − credit notes, floored at 0. */
export function netRevenueByOrder(
  orders: Array<{ id: string; pricing: unknown }>,
  refunds: RefundForReporting[],
): Map<string, number> {
  const credited = new Map<string, number>();
  for (const r of refunds) {
    credited.set(
      r.payment.orderId,
      (credited.get(r.payment.orderId) ?? 0) + creditNoteValue(r),
    );
  }
  const out = new Map<string, number>();
  for (const o of orders) {
    const total = Number((o.pricing as { total?: unknown } | null)?.total ?? 0);
    out.set(o.id, roundMoney(Math.max(0, total - (credited.get(o.id) ?? 0))));
  }
  return out;
}

/** Longest reporting window (days) a revenue query may cover. */
export const MAX_REVENUE_WINDOW_DAYS = 366;

type RawPrisma = {
  $queryRaw: <T = unknown>(
    query: Prisma.Sql,
  ) => Prisma.PrismaPromise<T> | Promise<T>;
};

/**
 * One order's net revenue, in SQL: the invoice total minus the credit-note
 * value of its COMPLETED refunds (`coalesce(credit_note_amount, amount)`),
 * aggregated per order through its payments in a LATERAL join, floored at 0.
 * Tenant-scoped on the order, payment and refund rows. Soft-deleted payments
 * are skipped, as they are when the order's balance is derived: only a
 * payment holding no money (e.g. fully refunded) can be deleted at all.
 */
function netRevenueOrdersSql(
  restaurantId: string,
  from: Date,
  to: Date | null,
): Prisma.Sql {
  return Prisma.sql`
    SELECT o.created_at,
           GREATEST(0, COALESCE((o.pricing->>'total')::numeric, 0) - COALESCE(r.credited, 0)) AS net
    FROM orders o
    LEFT JOIN LATERAL (
      SELECT SUM(COALESCE(rf.credit_note_amount, rf.amount)) AS credited
      FROM refunds rf
      JOIN payments p ON p.id = rf.payment_id
      WHERE p.order_id = o.id
        AND p.restaurant_id = o.restaurant_id
        AND p.deleted_at IS NULL
        AND rf.restaurant_id = o.restaurant_id
        AND rf.status = 'completed'
    ) r ON TRUE
    WHERE o.restaurant_id = ${restaurantId}
      AND o.deleted_at IS NULL
      AND o.status = 'completed'
      AND o.payment_status IN (${Prisma.join([...REVENUE_PAYMENT_STATUSES])})
      AND o.created_at >= ${from}
      ${to ? Prisma.sql`AND o.created_at < ${to}` : Prisma.empty}
  `;
}

/** Net revenue and order count over [from, to). */
export async function sumNetRevenue(
  prisma: RawPrisma,
  restaurantId: string,
  from: Date,
  to: Date,
): Promise<{ revenue: number; orders: number }> {
  const rows = await prisma.$queryRaw<
    Array<{ revenue: Prisma.Decimal | number | null; orders: bigint | number }>
  >(Prisma.sql`
    SELECT COALESCE(SUM(t.net), 0) AS revenue, COUNT(*) AS orders
    FROM (${netRevenueOrdersSql(restaurantId, from, to)}) t
  `);
  const row = rows[0];
  return {
    revenue: roundMoney(Number(row?.revenue ?? 0)),
    orders: Number(row?.orders ?? 0),
  };
}

/** Net revenue per UTC calendar day since `from`. */
export async function netRevenueByDay(
  prisma: RawPrisma,
  restaurantId: string,
  from: Date,
): Promise<Array<{ date: string; revenue: number; orders: number }>> {
  const rows = await prisma.$queryRaw<
    Array<{
      date: string;
      revenue: Prisma.Decimal | number | null;
      orders: bigint | number;
    }>
  >(Prisma.sql`
    SELECT DATE(t.created_at)::text AS date,
           COALESCE(SUM(t.net), 0) AS revenue,
           COUNT(*) AS orders
    FROM (${netRevenueOrdersSql(restaurantId, from, null)}) t
    GROUP BY DATE(t.created_at)
    ORDER BY date
  `);
  return rows.map((r) => ({
    date: r.date,
    revenue: roundMoney(Number(r.revenue ?? 0)),
    orders: Number(r.orders),
  }));
}
