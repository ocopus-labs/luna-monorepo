// CH-5b: QA P0-1, kitchen done is not closed. The status this request really
// writes: a close with money due and no manager closing it unpaid means "the
// food is out" (`serving`, the bill stays open and payable, the table held);
// kitchen done on a settled order closes it.
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { closeOutcome, closesOnSettle, hasBalanceDue } from '@ocopus/domain';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import type {
  LockedOrder,
  OrderStatusDeps,
  StatusPlan,
  StatusRequest,
  StatusTxResult,
  Tx,
} from '../interfaces/order-status.interface';
import {
  offlineNoopOutcome,
  paymentStateOf,
  unchangedOutcome,
} from './status-facts';

export type TargetResolution = { plan: StatusPlan } | { noop: StatusTxResult };

/** QA-5: a prepaid delivery stays open until it is delivered. */
async function deliveryFact(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): Promise<{ deliveryUnderWay?: boolean }> {
  if (existing.orderType !== 'delivery') return {};
  return {
    deliveryUnderWay: await deps.deliveryUnderWay(
      tx,
      req.businessId,
      req.orderId,
    ),
  };
}

/**
 * Kitchen done on a settled order closes it, except a prepaid dine-in order
 * at a table: the party has just been served and keeps its table until
 * staff close it or end the session.
 */
async function kitchenDonePlan(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): Promise<StatusPlan> {
  const payState = await paymentStateOf(tx, existing);
  const closes = closesOnSettle({
    status: 'serving',
    balanceDue: payState.balanceDue,
    orderType: existing.orderType,
    tableId: existing.tableId,
    paidAfterKitchenDone: false,
    ...(await deliveryFact(tx, req, existing, deps)),
  });
  return {
    target: closes ? 'completed' : 'serving',
    closeUnpaidDue: null,
    kitchenDone: true,
  };
}

/**
 * Closing unpaid on purpose: MANAGER+. Offline, only the manager's own
 * capture (a device-PIN approval carries caps sized for discounts and voids,
 * not for writing off a bill).
 */
function assertMayCloseUnpaid(req: StatusRequest): void {
  const role = req.offline ? req.offline.actor.role : (req.actor?.role ?? '');
  if (getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER)) return;
  throw new ForbiddenException({
    code: 'ORDER_CLOSE_UNPAID_REQUIRES_MANAGER',
    message:
      'This order still has money to pay. Take the payment, or ask a manager to close it unpaid.',
  });
}

function closeWithDue(
  req: StatusRequest,
  plan: StatusPlan,
  balanceDue: number,
): StatusPlan {
  if (!hasBalanceDue(balanceDue)) return plan;
  assertMayCloseUnpaid(req);
  return { ...plan, closeUnpaidDue: balanceDue };
}

/**
 * A close of a kitchen-done order with money due. QA-5: delivered, it stays
 * open on the till and closes on its payment. Offline: a device's close of a
 * bill the server still has money on (re-priced since): the order stays
 * open, nothing to undo.
 */
async function unpaidClose(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
): Promise<StatusTxResult> {
  if (req.deliveryMove) return unchangedOutcome(existing, null, true);
  if (req.offline) return offlineNoopOutcome(tx, req, existing);
  throw new ConflictException({
    code: 'ORDER_UNPAID',
    message:
      'This order still has money to pay. Take the payment first; a manager can close it unpaid.',
  });
}

async function closePlan(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
): Promise<TargetResolution> {
  const payState = await paymentStateOf(tx, existing);
  const outcome = closeOutcome({
    status: existing.status,
    balanceDue: payState.balanceDue,
    closeUnpaid: req.dto.closeUnpaid === true && !req.settledClose,
    orderType: existing.orderType,
  });
  const plan: StatusPlan = {
    target: 'completed',
    closeUnpaidDue: null,
    kitchenDone: false,
  };
  if (outcome === 'close') {
    return { plan: closeWithDue(req, plan, payState.balanceDue) };
  }
  if (outcome === 'kitchen_done') {
    return { plan: { ...plan, target: 'serving', kitchenDone: true } };
  }
  if (outcome === 'unpaid')
    return { noop: await unpaidClose(tx, req, existing) };
  return { plan };
}

export async function resolveTarget(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): Promise<TargetResolution> {
  const status = req.dto.status;
  if (status === 'serving') {
    return { plan: await kitchenDonePlan(tx, req, existing, deps) };
  }
  if (status === 'completed') return closePlan(tx, req, existing);
  return { plan: { target: status, closeUnpaidDue: null, kitchenDone: false } };
}
