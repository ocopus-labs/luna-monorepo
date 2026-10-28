import type { Refund } from '@prisma/client';
import { gatewayErrorMessage } from 'src/lib/payments';
import { completeGatewayRefund } from './finish-gateway-refund';
import { claimRefundLease } from './refund-locks';
import type { GatewayName, RefundDeps } from './refund.types';

/** What one reconciler run did. */
export interface ReconcileTally {
  completed: number;
  failed: number;
  skipped: number;
}

/** Claim one stale row's lease and finish it; how that went. */
async function reconcileOne(
  deps: RefundDeps,
  row: Refund,
): Promise<keyof ReconcileTally> {
  if (!(await claimRefundLease(deps.prisma, row.businessId, row.id))) {
    return 'skipped';
  }
  try {
    await completeGatewayRefund(deps, {
      businessId: row.businessId,
      refund: row,
      gateway: row.gateway as GatewayName,
      staffId: row.refundedBy,
      context: undefined,
      resume: true,
    });
    return 'completed';
  } catch (error) {
    deps.logger.warn(
      `Refund reconciler: ${row.idempotencyKey} not finished: ${gatewayErrorMessage(error)}`,
    );
    return 'failed';
  }
}

/**
 * Refund reconciler: finish gateway refunds left `pending` whose lease has
 * expired (unknown gateway outcome, or the process died between the gateway
 * call and the commit). Each row is claimed with the lease first, so this
 * never races a live request or another instance; the gateway is asked for
 * the existing refund before anything is created.
 */
export async function reconcilePendingRefunds(
  deps: RefundDeps,
): Promise<ReconcileTally> {
  const now = new Date();
  const stale = await deps.prisma.refund.findMany({
    where: {
      status: 'pending',
      gateway: { in: ['razorpay', 'stripe'] },
      OR: [{ resumeLeaseUntil: null }, { resumeLeaseUntil: { lt: now } }],
    },
    take: 50,
  });
  const tally: ReconcileTally = { completed: 0, failed: 0, skipped: 0 };
  for (const row of stale) {
    tally[await reconcileOne(deps, row)] += 1;
  }
  if (stale.length > 0) {
    deps.logger.log(
      `Refund reconciler: ${tally.completed} completed, ${tally.failed} not finished, ${tally.skipped} skipped`,
    );
  }
  return tally;
}
