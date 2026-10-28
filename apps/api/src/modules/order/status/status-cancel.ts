// CH-5b: what a staff cancel needs before it is written. QA P1-7: cancelling
// an order the kitchen has or that has a payment needs MANAGER+ or their
// approval, online as offline (OFF-07). ORD-16: a settled order can't be
// cancelled with the money still held; the refund comes first.
import { BadRequestException } from '@nestjs/common';
import { assertNoArmedGatewayAttempt, MONEY_EPSILON } from 'src/lib/payments';
import type { OrderItem } from '../interfaces';
import type {
  LockedOrder,
  OrderStatusDeps,
  StatusRequest,
  Tx,
} from '../interfaces/order-status.interface';
import { isCancel, paymentStateOf } from './status-facts';

/**
 * Not a decision on a waiting order (accept/reject has its own rule), a
 * customer's own cancel, a sweep, or an offline replay.
 */
const needsCancelApproval = (req: StatusRequest, existing: LockedOrder) =>
  isCancel(req) &&
  (!req.offline || req.offline.online) &&
  !req.publicCancel &&
  !req.opts.decision &&
  existing.status !== 'pending_approval';

function liveLineSentToKitchen(
  existing: LockedOrder,
  deps: OrderStatusDeps,
): boolean {
  return (existing.items as unknown as OrderItem[]).some(
    (i) => i.status !== 'cancelled' && deps.lineSentToKitchen(existing, i),
  );
}

/**
 * The approving manager, or null when none was needed. Captured online and
 * sent through sync: the online rule, with a manager's device-PIN approval
 * standing in for the token.
 */
async function cancelApproval(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): Promise<string | null> {
  if (!needsCancelApproval(req, existing)) return null;
  if (req.offline?.approver) return req.offline.approver.userId;
  return deps.requireOrderActionApproval(tx, {
    businessId: req.businessId,
    orderId: req.orderId,
    staffId: req.staffId,
    actor: req.actor,
    action: 'cancel',
    sentToKitchen: liveLineSentToKitchen(existing, deps),
    paid: existing.paymentStatus !== 'pending',
    token: req.offline ? undefined : req.dto.managerApprovalToken,
  });
}

/**
 * Money held: refund first (it goes back through the gateway for online
 * payments). A card/online charge that may have taken money: a manager
 * checks and clears it (audited) first (BE-POS-06).
 */
async function assertNothingHeld(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
): Promise<void> {
  const state = await paymentStateOf(tx, existing);
  if (state.netPaid > MONEY_EPSILON) {
    throw new BadRequestException({
      code: 'REFUND_REQUIRED',
      message: `This order has ${state.netPaid} paid on it. Refund the payment(s) before cancelling it.`,
    });
  }
  await assertNoArmedGatewayAttempt(tx, req.businessId, req.orderId);
}

/** Checks a cancel; returns the manager whose till-PIN approval allowed it. */
export async function checkCancel(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): Promise<string | null> {
  const approvedBy = await cancelApproval(tx, req, existing, deps);
  if (isCancel(req)) await assertNothingHeld(tx, req, existing);
  return approvedBy;
}
