// CH-10: the Orders badges and the order-list summary (OrderService.
// getOrderCounts / getOrdersSummary, unchanged): one SQL statement each.
import type { BusinessId } from '@ocopus/domain';
import { OFFLINE_FLAGS } from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import { INVOICED_PAYMENT_STATUSES, roundMoney } from 'src/lib/payments';
import type { PrismaService } from 'src/modules/prisma';
import type { OrderListFilters } from '../interfaces/order-service.interface';
import { orderFiltersSql } from './order-filters';

/** `getOrderCounts`' options: MANAGER+ also see the offline-review count. */
export interface OrderCountsOptions {
  offlineReview: boolean;
}

type CountsRow = {
  pending_approval: number;
  open: number;
  offline_review?: number;
};

type SummaryRow = {
  count: bigint | number;
  revenue_orders: bigint | number;
  gross: Prisma.Decimal | number | string | null;
  refunds: Prisma.Decimal | number | string | null;
};

/** The offline-review count column, by the review list's rule. */
function offlineReviewColumn(businessId: BusinessId): Prisma.Sql {
  return Prisma.sql`,
        (
          SELECT COUNT(*)::int FROM orders r
          WHERE r.business_id = ${businessId}
            AND r.deleted_at IS NULL
            AND r.created_at >= now() - interval '30 days'
            AND cardinality(r.offline_flags) > 0
            AND EXISTS (
              SELECT 1 FROM unnest(r.offline_flags) AS f(flag)
              WHERE f.flag = ANY(${[...OFFLINE_FLAGS]}::text[])
                AND (
                  NOT (f.flag = ANY(r.offline_reviewed_flags))
                  OR (
                    r.offline_reviewed_at IS NOT NULL
                    AND EXISTS (
                      SELECT 1 FROM audit_logs a
                      WHERE a.business_id = ${businessId}
                        AND a.resource = 'order'
                        AND a.resource_id = r.id
                        AND a.action = 'sync.command_applied'
                        AND a.created_at > r.offline_reviewed_at
                        AND (a.details -> 'flags') ? f.flag
                    )
                  )
                )
            )
        ) AS offline_review`;
}

/**
 * Perf PR 2: the Orders badges in one statement, instead of a full
 * `GET …/orders?status=pending_approval&limit=1` (four queries) per badge.
 * `open` is what the kitchen works on (active → serving). `offlineReview`
 * (MANAGER+ only; null for anyone else) counts orders under
 * Orders › Offline review with something still open, by the review list's
 * rule: a known offline flag never acknowledged, or raised again after the
 * acknowledgement (a later `sync.command_applied` carrying it), over the
 * same last 30 days. Counts only, no money.
 */
export async function orderCounts(
  prisma: PrismaService,
  businessId: BusinessId,
  opts: OrderCountsOptions,
): Promise<{
  pendingApproval: number;
  open: number;
  offlineReview: number | null;
}> {
  const offline = opts.offlineReview
    ? offlineReviewColumn(businessId)
    : Prisma.empty;
  const [row] = await prisma.$queryRaw<Array<CountsRow>>(Prisma.sql`
      SELECT
        COUNT(*) FILTER (WHERE o.status = 'pending_approval')::int AS pending_approval,
        COUNT(*) FILTER (WHERE o.status IN ('active', 'preparing', 'ready', 'serving'))::int AS open
        ${offline}
      FROM orders o
      WHERE o.business_id = ${businessId}
        AND o.deleted_at IS NULL
        AND o.status IN ('pending_approval', 'active', 'preparing', 'ready', 'serving')`);
  return {
    pendingApproval: Number(row?.pending_approval ?? 0),
    open: Number(row?.open ?? 0),
    offlineReview: opts.offlineReview ? Number(row?.offline_review ?? 0) : null,
  };
}

/**
 * BE-ORD-01: count, gross, refunds and net over every order matching the
 * `GET …/orders` filters, in one SQL aggregate (never a page sum).
 *
 * Money counts only for invoiced orders (`completed`, payment status
 * `paid` / `partially_refunded` / `refunded`). Refunds are the credit-note
 * value (`coalesce(credit_note_amount, amount)`) of COMPLETED refunds on
 * the order's live payments, capped per order at its total. This is an
 * order-list filter aggregate (orders dated by creation, refunds netted on
 * their own order), deliberately not period net sales (analytics-brief
 * BE-ANA-01 (c)): that is `salesFigures` in `src/lib/reporting`.
 */
export async function ordersSummary(
  prisma: PrismaService,
  businessId: BusinessId,
  filters?: OrderListFilters,
) {
  const rows = await prisma.$queryRaw<Array<SummaryRow>>(Prisma.sql`
      SELECT
        COUNT(*) AS count,
        COUNT(*) FILTER (WHERE t.invoiced) AS revenue_orders,
        COALESCE(SUM(t.total) FILTER (WHERE t.invoiced), 0) AS gross,
        COALESCE(SUM(LEAST(t.total, t.credited)) FILTER (WHERE t.invoiced), 0) AS refunds
      FROM (
        SELECT
          GREATEST(0, COALESCE((o.pricing->>'total')::numeric, 0)) AS total,
          (o.status = 'completed'
            AND o.payment_status IN (${Prisma.join([...INVOICED_PAYMENT_STATUSES])})) AS invoiced,
          COALESCE(r.credited, 0) AS credited
        FROM orders o
        LEFT JOIN LATERAL (
          SELECT SUM(COALESCE(rf.credit_note_amount, rf.amount)) AS credited
          FROM refunds rf
          JOIN payments p ON p.id = rf.payment_id
          WHERE p.order_id = o.id
            AND p.business_id = o.business_id
            AND p.deleted_at IS NULL
            AND rf.business_id = o.business_id
            AND rf.status = 'completed'
        ) r ON TRUE
        WHERE ${orderFiltersSql(businessId, filters)}
      ) t
    `);
  const row = rows[0];
  const gross = roundMoney(Number(row?.gross ?? 0));
  const refunds = roundMoney(Number(row?.refunds ?? 0));
  return {
    summary: {
      count: Number(row?.count ?? 0),
      revenueOrders: Number(row?.revenue_orders ?? 0),
      gross,
      refunds,
      net: roundMoney(gross - refunds),
    },
  };
}
