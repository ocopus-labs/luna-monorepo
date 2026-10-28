// CH-5b: the customer cancels their own order (Q3, CUS-13c), or the sweep
// expires an unpaid one (BE-OO-06): only while the restaurant hasn't decided
// it and nothing is paid or reported. The tracker's check is advisory; this
// one, under the lock, is the rule, so a restaurant accepting at the same
// moment wins or loses cleanly.
import { ConflictException } from '@nestjs/common';
import {
  gatewayPaymentInFlight,
  selfReportIdempotencyKey,
} from 'src/lib/payments';
import type {
  LockedOrder,
  StatusRequest,
  Tx,
} from '../interfaces/order-status.interface';
import { orderMark } from './status-facts';

/** The customer's "I paid" report, still open. */
function findSelfReport(tx: Tx, req: StatusRequest) {
  return tx.payment.findFirst({
    where: {
      businessId: req.businessId,
      orderId: req.orderId,
      idempotencyKey: selfReportIdempotencyKey(req.orderId),
      status: 'pending',
      deletedAt: null,
    },
    select: { id: true },
  });
}

/**
 * Not a waiting unpaid cancel, a reject under way, or a Stripe or Dodo
 * payment the customer started that may still capture (cancelling under it
 * would charge a cancelled order). Read from the locked row alone.
 */
function cancelStateBlocks(req: StatusRequest, existing: LockedOrder): boolean {
  return (
    req.dto.status !== 'cancelled' ||
    existing.status !== 'pending_approval' ||
    existing.paymentStatus !== 'pending' ||
    Boolean(orderMark(existing, 'rejectingAt')) ||
    gatewayPaymentInFlight(existing.timestamps)
  );
}

/**
 * The sweep: anything that touched the order since the cutoff (a payment
 * starting, a staff edit) or any gateway attempt still open keeps it alive.
 */
async function expiryBlocks(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
): Promise<boolean> {
  const cutoff = req.expireUnpaid;
  if (!cutoff) return false;
  if (existing.updatedAt.getTime() >= cutoff.notTouchedSince.getTime()) {
    return true;
  }
  const attempt = await tx.pendingGatewayAttempt.findFirst({
    where: { businessId: req.businessId, orderId: req.orderId },
    select: { id: true },
  });
  return Boolean(attempt);
}

export async function assertPublicCancelAllowed(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
): Promise<void> {
  if (!req.publicCancel) return;
  // CH-FX1: the open "I paid" report is read only for a cancel the row
  // itself allows (not on every public status change).
  const blocked =
    cancelStateBlocks(req, existing) ||
    Boolean(await findSelfReport(tx, req)) ||
    (await expiryBlocks(tx, req, existing));
  if (!blocked) return;
  throw new ConflictException({
    code: 'ORDER_NOT_CANCELLABLE',
    message:
      existing.status === 'cancelled'
        ? 'This order is already cancelled.'
        : 'This order can no longer be cancelled. Contact the restaurant to change it.',
    details: {
      status: existing.status,
      paymentStatus: existing.paymentStatus,
    },
  });
}
