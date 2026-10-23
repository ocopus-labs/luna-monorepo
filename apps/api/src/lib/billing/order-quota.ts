import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  resolveEntitlement,
  type Entitlement,
  type EntitlementPrisma,
} from './entitlement';
import { businessMonthRange } from './period';

export type OrderQuotaTx = EntitlementPrisma & {
  restaurant: Pick<Prisma.TransactionClient['restaurant'], 'findUnique'>;
  usageRecord: Pick<
    Prisma.TransactionClient['usageRecord'],
    | 'createMany'
    | 'updateMany'
    | 'updateManyAndReturn'
    | 'findUnique'
    | 'findMany'
  >;
};

/**
 * The plan limit the order counter may trust without re-reading the plan
 * (perf PR 2): resolved before the transaction (or carried in the business's
 * cached access state, which every billing change invalidates). Used only
 * until `validUntil`, the next instant the entitlement could change on its
 * own (a trial, comp, grace or paid period ending); after that, or with no
 * hint, the counter resolves the plan itself.
 */
export interface OrderQuotaHint {
  /** Monthly order limit; `-1` = unlimited. */
  limit: number;
  /** ISO or Date; null = no boundary. */
  validUntil: Date | string | null;
}

/** The hint for an entitlement resolved at `now`. */
export function orderQuotaHintOf(
  entitlement: Pick<
    Entitlement,
    | 'limits'
    | 'trialEndsAt'
    | 'compUntil'
    | 'pastDueEndsAt'
    | 'periodEnd'
    | 'pendingPlanEffectiveAt'
  > &
    Partial<Pick<Entitlement, 'grantsValidUntil'>>,
  now: Date = new Date(),
): OrderQuotaHint {
  const boundaries = [
    entitlement.trialEndsAt,
    entitlement.compUntil,
    entitlement.pastDueEndsAt,
    entitlement.periodEnd,
    entitlement.pendingPlanEffectiveAt,
    // A grant ending can lower the limit (a `tier:` comp running out).
    entitlement.grantsValidUntil,
  ]
    .map((d) => (d ? new Date(d).getTime() : NaN))
    .filter((t) => Number.isFinite(t) && t > now.getTime());
  return {
    limit: entitlement.limits.ordersPerMonth,
    validUntil: boundaries.length
      ? new Date(Math.min(...boundaries)).toISOString()
      : null,
  };
}

/** The hint's limit when it is well-formed and still in force at `now`. */
export function usableOrderQuotaLimit(
  hint: OrderQuotaHint | null | undefined,
  now: Date,
): number | null {
  if (!hint || !Number.isInteger(hint.limit) || hint.limit < -1) return null;
  if (hint.validUntil != null) {
    const until = new Date(hint.validUntil).getTime();
    if (!Number.isFinite(until) || now.getTime() >= until) return null;
  }
  return hint.limit;
}

/** Customer-safe copy for online and QR orders (§3.4). */
export const ONLINE_ORDER_LIMIT_MESSAGE =
  "This outlet can't take online orders right now.";

/**
 * Count one order against the business's monthly limit, **inside the order's
 * transaction** (BE-PA-08, BE-PA-20). The row for (business, local month:
 * the business's own timezone, IST when unset, plans v2) is
 * created if missing, then incremented with the limit in the WHERE clause:
 *
 *   UPDATE usage_records SET orders_count = orders_count + 1
 *   WHERE restaurant_id = $1 AND period_start = $2 AND orders_count < $limit
 *
 * Postgres re-checks the predicate after waiting on the row lock, so two
 * concurrent 300th orders on Free can't both pass: the second sees 300 and
 * updates nothing. Zero rows updated → `PLAN_LIMIT_REACHED`, which rolls the
 * whole order back. If the order transaction fails later the increment rolls
 * back with it. A business with no subscription row gets the Free limit.
 *
 * Call it last in the transaction: it holds the usage row's lock until
 * commit, and every order of the business queues behind it.
 *
 * Fast path (perf PR 2): with a usable `hint` and the business `timezone`
 * known, the common case (this month's row exists, under the limit) is the
 * one `UPDATE … WHERE orders_count < $limit RETURNING orders_count`. Zero
 * rows (no row yet this month, at the limit, or a stale hint) falls through
 * to the full path below, which resolves the live entitlement and decides.
 */
export async function consumeOrderQuota(
  tx: OrderQuotaTx,
  restaurantId: string,
  opts: {
    now?: Date;
    channel?: 'staff' | 'online';
    /**
     * OFF-03a: a sale a till already made offline is counted even past the
     * limit (never refused: it happened); `over` says it went past.
     */
    allowOver?: boolean;
    /** The plan limit read before the transaction (see {@link OrderQuotaHint}). */
    hint?: OrderQuotaHint | null;
    /**
     * The business timezone when the caller already read it; `undefined`
     * = read it here.
     */
    timezone?: string | null;
  } = {},
): Promise<{ used: number; limit: number; over?: boolean }> {
  const now = opts.now ?? new Date();
  const timezone =
    opts.timezone !== undefined
      ? opts.timezone
      : (
          await tx.restaurant.findUnique({
            where: { id: restaurantId },
            select: { timezone: true },
          })
        )?.timezone;
  const { start, end } = businessMonthRange(now, timezone);

  const hinted = usableOrderQuotaLimit(opts.hint, now);
  if (hinted !== null) {
    const rows = await tx.usageRecord.updateManyAndReturn({
      where: {
        restaurantId,
        periodStart: start,
        ...(hinted === -1 ? {} : { ordersCount: { lt: hinted } }),
      },
      data: { ordersCount: { increment: 1 } },
      select: { ordersCount: true },
    });
    if (rows.length > 0) return { used: rows[0].ordersCount, limit: hinted };
  }

  const entitlement = await resolveEntitlement(tx, restaurantId, now);
  const limit = entitlement.limits.ordersPerMonth;

  // The month's row, created on first use. A new key can overlap a row kept
  // under another key: the IST month this count used before plans v2, or
  // the old zone after the owner changed the business timezone. The new
  // row starts from the highest overlapping count, so neither a deploy nor
  // a timezone change hands out a fresh 300.
  const existing = await tx.usageRecord.findUnique({
    where: { restaurantId_periodStart: { restaurantId, periodStart: start } },
    select: { ordersCount: true },
  });
  if (!existing) {
    const carried = await carriedOrderCount(tx, restaurantId, start, end);
    // INSERT … ON CONFLICT DO NOTHING: never a unique violation, which would
    // abort the surrounding transaction.
    await tx.usageRecord.createMany({
      data: [
        {
          restaurantId,
          periodStart: start,
          periodEnd: end,
          ordersCount: carried,
        },
      ],
      skipDuplicates: true,
    });
  }

  const where: Prisma.UsageRecordWhereInput = {
    restaurantId,
    periodStart: start,
    ...(limit === -1 ? {} : { ordersCount: { lt: limit } }),
  };
  const updated = await tx.usageRecord.updateMany({
    where,
    data: { ordersCount: { increment: 1 } },
  });

  const row = await tx.usageRecord.findUnique({
    where: { restaurantId_periodStart: { restaurantId, periodStart: start } },
    select: { ordersCount: true },
  });
  const used = row?.ordersCount ?? 0;

  if (updated.count === 0 && opts.allowOver) {
    await tx.usageRecord.updateMany({
      where: { restaurantId, periodStart: start },
      data: { ordersCount: { increment: 1 } },
    });
    return { used: used + 1, limit, over: true };
  }
  if (updated.count === 0) {
    // Online and QR callers are the public: no plan or usage details.
    if (opts.channel === 'online') {
      throw new ForbiddenException({
        code: 'PLAN_LIMIT_REACHED',
        message: ONLINE_ORDER_LIMIT_MESSAGE,
      });
    }
    throw new ForbiddenException({
      code: 'PLAN_LIMIT_REACHED',
      message: `This business has used its ${limit} bills for the month on the ${entitlement.plan.displayName} plan. The owner can upgrade for unlimited bills.`,
      details: {
        metric: 'ordersPerMonth',
        limit,
        used,
        businessId: restaurantId,
      },
    });
  }
  return { used, limit };
}

/**
 * The highest count among this business's usage rows that overlap
 * `[start, end)` under another key (0 when none). Read by the order
 * counter when it creates a month row, and by the usage meter.
 */
export async function carriedOrderCount(
  db: {
    usageRecord: Pick<Prisma.TransactionClient['usageRecord'], 'findMany'>;
  },
  restaurantId: string,
  start: Date,
  end: Date,
): Promise<number> {
  const rows = await db.usageRecord.findMany({
    where: {
      restaurantId,
      periodStart: { lt: end },
      periodEnd: { gt: start },
    },
    select: { periodStart: true, ordersCount: true },
  });
  return rows
    .filter((r) => r.periodStart.getTime() !== start.getTime())
    .reduce((m, r) => Math.max(m, r.ordersCount), 0);
}
