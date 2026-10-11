import type { Prisma } from '@prisma/client';
import { isGatewayBilled } from './gateway-billed';

/**
 * MRR ledger (platform-admin brief §7 P1/P2). MRR is per business: a business
 * has at most one paying subscription, so its MRR is that row's monthly-
 * normalised recurring amount (ex-GST, after recurring discounts, from Dodo),
 * or 0. Every change writes one `subscription_mrr_events` row inside the
 * transaction that changed the state.
 */

export type MrrKind =
  'new' | 'expansion' | 'contraction' | 'churn' | 'reactivation';

/** Monthly-normalised amount: yearly ÷ 12, rounded to the paisa (P1). */
export function monthlyPaise(
  amountPaise: number | null | undefined,
  interval: string | null | undefined,
): number {
  if (!amountPaise || amountPaise <= 0) return 0;
  return (interval ?? 'month') === 'year'
    ? Math.round(amountPaise / 12)
    : amountPaise;
}

/**
 * The MRR a row contributes: paying = gateway-billed (Dodo or Razorpay), `active` or `past_due`
 * (past due is "at risk", still counted), recurring amount > 0. A scheduled
 * cancel stays `active` until Dodo executes it at the period end, so it
 * counts until then (P1). Trials, comps, on hold, Free and terminal rows
 * contribute 0.
 */
export function mrrOfRow(row: {
  status: string;
  source: string;
  recurringAmountPaise: number | null;
  billingInterval: string;
}): number {
  if (!isGatewayBilled(row)) return 0;
  if (row.status !== 'active' && row.status !== 'past_due') return 0;
  return monthlyPaise(row.recurringAmountPaise, row.billingInterval);
}

export function classifyMrrChange(
  before: number,
  after: number,
  paidBefore: boolean,
): MrrKind | null {
  if (before === after) return null;
  if (before === 0) return paidBefore ? 'reactivation' : 'new';
  if (after === 0) return 'churn';
  return after > before ? 'expansion' : 'contraction';
}

export type MrrTx = {
  subscriptionMrrEvent: Pick<
    Prisma.TransactionClient['subscriptionMrrEvent'],
    'findFirst' | 'create'
  >;
};

/**
 * Record the business's MRR moving to `after` (no row when unchanged). The
 * previous value is the business's latest ledger entry, so out-of-band
 * changes can't double-count.
 */
export async function recordMrr(
  tx: MrrTx,
  input: {
    restaurantId: string | null;
    subscriptionId: string | null;
    after: number;
    currency?: string;
    occurredAt: Date;
    cause: string;
    backfill?: boolean;
  },
): Promise<MrrKind | null> {
  if (!input.restaurantId && !input.subscriptionId) return null;
  const scope = input.restaurantId
    ? { restaurantId: input.restaurantId }
    : { subscriptionId: input.subscriptionId };
  const last = await tx.subscriptionMrrEvent.findFirst({
    where: scope,
    orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
    select: { mrrAfterPaise: true },
  });
  const before = last?.mrrAfterPaise ?? 0;
  let paidBefore = false;
  if (before === 0 && input.after > 0) {
    paidBefore = !!(await tx.subscriptionMrrEvent.findFirst({
      where: { ...scope, mrrAfterPaise: { gt: 0 } },
      select: { mrrAfterPaise: true },
    }));
  }
  const kind = classifyMrrChange(before, input.after, paidBefore);
  if (!kind) return null;
  await tx.subscriptionMrrEvent.create({
    data: {
      restaurantId: input.restaurantId,
      subscriptionId: input.subscriptionId,
      kind,
      mrrBeforePaise: before,
      mrrAfterPaise: input.after,
      currency: input.currency ?? 'INR',
      occurredAt: input.occurredAt,
      cause: input.cause,
      backfill: input.backfill ?? false,
    },
  });
  return kind;
}
