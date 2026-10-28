// CH-5b: the requests that end before any rule is checked, under the lock:
// a delivery move or settle-close that no longer applies, and an offline
// replay the server is already at. Also the offline cancel rule (OFF-07).
import { ForbiddenException } from '@nestjs/common';
import {
  closesOnSettle,
  OPEN_ORDER_STATUSES,
  orderFlowOf,
} from '@ocopus/domain';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { OrderItem } from '../interfaces';
import type {
  LockedOrder,
  OrderStatusDeps,
  StatusRequest,
  StatusTxResult,
  Tx,
} from '../interfaces/order-status.interface';
import {
  offlineNoopOutcome,
  paymentStateOf,
  unchangedOutcome,
} from './status-facts';

const KITCHEN_STATES = ['preparing', 'ready', 'serving'];

/** QA-5: a delivery move acts only on an accepted open order (picked up: before kitchen done). */
function deliveryMoveIsStale(
  req: StatusRequest,
  existing: LockedOrder,
): boolean {
  if (!req.deliveryMove) return false;
  if (!(OPEN_ORDER_STATUSES as readonly string[]).includes(existing.status)) {
    return true;
  }
  return req.deliveryMove === 'picked_up' && existing.status === 'serving';
}

/** QA P0-1: the settle-close acts only on a kitchen-done order with nothing left to pay. */
async function settleCloseDeclined(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): Promise<boolean> {
  if (!req.settledClose) return false;
  const settleState = await paymentStateOf(tx, existing);
  const facts = await deps.settleCloseFacts(tx, req.businessId, existing);
  return !closesOnSettle({
    status: existing.status,
    balanceDue: settleState.balanceDue,
    ...facts,
  });
}

/** ORD-1: a kitchen state on a `direct` order (counter, service) is a no-op, as on the device. */
function offlineReplayIsNoop(
  req: StatusRequest,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): boolean {
  if (deps.offlineStatusIsNoop(existing.status, req.dto.status)) return true;
  return (
    orderFlowOf(existing.orderType) === 'direct' &&
    KITCHEN_STATES.includes(req.dto.status)
  );
}

const isOfflineCancel = (offline: OfflineContext, status: string): boolean =>
  status === 'cancelled' && !offline.online;

/** The kitchen got it, or it has a payment. */
function orderHasMoneyOrKitchen(
  existing: LockedOrder,
  deps: OrderStatusDeps,
): boolean {
  return (
    existing.paymentStatus !== 'pending' ||
    (existing.items as unknown as OrderItem[]).some((i) =>
      deps.lineSentToKitchen(existing, i),
    )
  );
}

function offlineCancelNeedsManager(
  offline: OfflineContext,
  status: string,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): boolean {
  return (
    isOfflineCancel(offline, status) &&
    getRoleRank(offline.actor.role) < getRoleRank(USER_ROLES.MANAGER) &&
    !offline.approver &&
    orderHasMoneyOrKitchen(existing, deps)
  );
}

/**
 * OFF-07 (§9): the approver was in the grant but no longer a manager at
 * capture (an honest device that had not heard; flagged
 * `offline_approval_refused`). The till already cancelled it and told the
 * kitchen, so the cancel stands; the usual rules (a refund first when money
 * is held) still apply. Any other refused approval stays refused.
 */
function refuseOrFlagStaleApproval(offline: OfflineContext): void {
  if (offline.approval && offline.approvalStale) {
    offline.notes.cancelApprovalRefused = true;
    return;
  }
  throw new ForbiddenException({
    code: 'OFFLINE_ACTION_NOT_ALLOWED',
    message:
      'This order went to the kitchen or has a payment. Cancelling it offline needs a manager.',
  });
}

function judgeOfflineCancel(
  offline: OfflineContext,
  status: string,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): void {
  if (offlineCancelNeedsManager(offline, status, existing, deps)) {
    refuseOrFlagStaleApproval(offline);
    return;
  }
  const approver = isOfflineCancel(offline, status)
    ? offline.approver
    : undefined;
  if (approver) offline.notes.cancelApprovedBy = approver.userId;
}

async function offlineReplayStep(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): Promise<StatusTxResult | null> {
  if (!req.offline) return null;
  if (offlineReplayIsNoop(req, existing, deps)) {
    return offlineNoopOutcome(tx, req, existing);
  }
  judgeOfflineCancel(req.offline, req.dto.status, existing, deps);
  return null;
}

/** The outcome when the request ends here, else null (go on). */
export async function earlyExit(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
  deps: OrderStatusDeps,
): Promise<StatusTxResult | null> {
  if (deliveryMoveIsStale(req, existing)) {
    return unchangedOutcome(existing, null, true);
  }
  if (await settleCloseDeclined(tx, req, existing, deps)) {
    return unchangedOutcome(existing, null, true);
  }
  return offlineReplayStep(tx, req, existing, deps);
}
