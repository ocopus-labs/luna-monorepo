import { Prisma } from '@prisma/client';
import {
  CUSTOMER_MANAGER_ROLES,
  REVENUE_PAYMENT_STATUSES,
  maskEmailAddress,
  maskPhoneLast4,
} from '@ocopus/domain';
import { roundMoney } from 'src/lib/payments/order-payment.util';

/**
 * Managers (SA/FO/OWNER/MANAGER) see full contact details in lists and can
 * merge, erase, export and record consent; STAFF see masked lists (D8). The
 * role lists live in `@ocopus/domain` so REST and MCP agree (BE-CUS-16).
 */
export function isCustomerManager(role: string | null | undefined): boolean {
  return !!role && (CUSTOMER_MANAGER_ROLES as readonly string[]).includes(role);
}

/** Who is asking, as the service needs it. */
export interface CustomerViewer {
  userId: string;
  role: string;
}

/** Per-customer order figures (completed orders; spend net of refunds). */
export interface CustomerAggregate {
  visits: number;
  spendNet: number;
  lastVisitAt: Date | null;
  firstVisitAt: Date | null;
}

export const EMPTY_AGGREGATE: CustomerAggregate = {
  visits: 0,
  spendNet: 0,
  lastVisitAt: null,
  firstVisitAt: null,
};

/**
 * The shared per-customer order aggregate (BE-CUS-41, -40): visits and
 * first/last visit from completed orders; spend from completed,
 * revenue-status orders net of completed refunds' credit-note value (the
 * Finance revenue rule). Tenant scoped on every table. `customerIds` narrows
 * it to a page; `null` covers the whole business (segments, audiences).
 *
 * Columns: customer_id, visits, spend_net, last_visit_at, first_visit_at.
 */
export function customerNetSpendSql(
  restaurantId: string,
  customerIds: string[] | null,
): Prisma.Sql {
  const narrow =
    customerIds === null
      ? Prisma.empty
      : Prisma.sql`AND o.customer_id IN (${Prisma.join(customerIds)})`;
  return Prisma.sql`
    SELECT o.customer_id,
           COUNT(*) AS visits,
           COALESCE(SUM(
             CASE WHEN o.payment_status IN (${Prisma.join([...REVENUE_PAYMENT_STATUSES])})
               THEN GREATEST(0, COALESCE((o.pricing->>'total')::numeric, 0) - COALESCE(r.credited, 0))
               ELSE 0 END
           ), 0) AS spend_net,
           MAX(o.created_at) AS last_visit_at,
           MIN(o.created_at) AS first_visit_at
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
      AND o.customer_id IS NOT NULL
      ${narrow}
      AND o.deleted_at IS NULL
      AND o.status = 'completed'
    GROUP BY o.customer_id`;
}

/** One SQL over the page's customers, through {@link customerNetSpendSql}. */
export async function loadCustomerAggregates(
  prisma: { $queryRaw: Prisma.TransactionClient['$queryRaw'] },
  restaurantId: string,
  customerIds: string[],
): Promise<Map<string, CustomerAggregate>> {
  const out = new Map<string, CustomerAggregate>();
  if (customerIds.length === 0) return out;
  const rows = await prisma.$queryRaw<
    Array<{
      customer_id: string;
      visits: bigint | number;
      spend_net: Prisma.Decimal | number | string | null;
      last_visit_at: Date | null;
      first_visit_at: Date | null;
    }>
  >(customerNetSpendSql(restaurantId, customerIds));
  for (const r of rows) {
    out.set(r.customer_id, {
      visits: Number(r.visits),
      spendNet: roundMoney(Number(r.spend_net ?? 0)),
      lastVisitAt: r.last_visit_at,
      firstVisitAt: r.first_visit_at,
    });
  }
  return out;
}

/** A decrypted customer row as the service holds it before shaping. */
export interface DecryptedCustomerRow {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  phoneLast4: string | null;
  tags: string[];
  status: string;
  createdAt: Date;
  erasedAt: Date | null;
}

/**
 * The list row (§5.1). STAFF get `phone`/`email` as null and only the masked
 * forms (D8, BE-CUS-23); managers get both. Erased rows carry no contact.
 */
export function shapeListRow(
  c: DecryptedCustomerRow,
  opts: {
    manager: boolean;
    aggregate: CustomerAggregate;
    emailConsent: string | null;
    loyalty: { points: number; tierName: string | null } | null;
  },
) {
  const erased = c.status === 'erased';
  const email = erased ? null : c.email;
  return {
    id: c.id,
    name: c.name,
    status: c.status,
    tags: c.tags,
    phone: opts.manager && !erased ? c.phone : null,
    email: opts.manager ? email : null,
    phoneMasked: erased ? '' : maskPhoneLast4(c.phoneLast4),
    emailMasked: maskEmailAddress(email),
    hasEmail: !!email,
    emailConsent: opts.emailConsent,
    visits: opts.aggregate.visits,
    spendNet: opts.aggregate.spendNet,
    lastVisitAt: opts.aggregate.lastVisitAt,
    points: opts.loyalty?.points ?? null,
    tierName: opts.loyalty?.tierName ?? null,
    createdAt: c.createdAt,
    erasedAt: c.erasedAt,
  };
}
