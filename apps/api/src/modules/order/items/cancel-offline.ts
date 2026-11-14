// CH-8: how a void replayed from a device is judged before the online rules
// (OFF-03a, OFF-07; offline-write-brief §4.5, §9): a line already cancelled
// is the same end state (a no-op), and a void after the KOT captured offline
// needs the grant's `voidAfterKot` or a manager's device-PIN approval.
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { OrderItem } from '../interfaces';
import type {
  CancelItemInput,
  CancelTxResult,
  LockedOrder,
  OrderItemsDeps,
  Tx,
} from '../interfaces/order-items.interface';
import { reReadOrder } from './item-common';

/** The device's own grant or approver may void a line after the KOT. */
const offlineMayVoidAfterKot = (offline: OfflineContext): boolean =>
  !!offline.grantStaff?.caps.voidAfterKot ||
  !!offline.approver?.caps.approveOffline;

/**
 * OFF-07 (§9): the approver was in the grant but no longer a manager at
 * capture (an honest device that had not heard). The VOID slip went to the
 * kitchen and the till's bill already left the line out, so the void stands,
 * flagged for the owner (`offline_approval_refused`). An approver who isn't
 * an approver in the grant (only a tampered device sends that) stays refused.
 */
function refuseOrFlagStaleApproval(offline: OfflineContext): void {
  if (offline.approval && offline.approvalStale) {
    offline.notes.voidAfterKotApprovalRefused = true;
    return;
  }
  throw new ForbiddenException({
    code: 'OFFLINE_ACTION_NOT_ALLOWED',
    message:
      'This line went to the kitchen. Voiding it offline needs a manager or a manager’s approval on the device.',
  });
}

/** A line the kitchen had, voided on a device while it was offline. */
function sentWhileOffline(
  offline: OfflineContext,
  existing: LockedOrder,
  line: OrderItem | undefined,
  deps: Pick<OrderItemsDeps, 'lineSentToKitchen'>,
): boolean {
  if (!line || offline.online) return false;
  return deps.lineSentToKitchen(existing, line);
}

/** The no-op answer to a void of a line that is already cancelled. */
async function alreadyCancelled(
  tx: Tx,
  input: CancelItemInput,
  existing: LockedOrder,
): Promise<CancelTxResult> {
  if (input.offline) input.offline.noop = true;
  return {
    replayed: true,
    order: await reReadOrder(tx, input.actor.businessId, input.orderId),
    state: { excess: 0 },
    stockStates: [],
    orderCancelled: false,
    derived: null,
    previousStatus: existing.status,
    freedStatus: null,
  };
}

/**
 * The offline replay's own rules, before the online ones. Returns the no-op
 * answer for a line already cancelled, else null (the void goes on).
 */
export async function judgeOfflineVoid(
  tx: Tx,
  input: CancelItemInput,
  existing: LockedOrder,
  deps: Pick<OrderItemsDeps, 'lineSentToKitchen'>,
): Promise<CancelTxResult | null> {
  const { offline } = input;
  if (!offline) return null;
  const line = (existing.items as unknown as OrderItem[]).find(
    (i) => i.id === input.itemId,
  );
  if (line?.status === 'cancelled') {
    return alreadyCancelled(tx, input, existing);
  }
  const sent = sentWhileOffline(offline, existing, line, deps);
  if (sent && !offlineMayVoidAfterKot(offline)) {
    refuseOrFlagStaleApproval(offline);
  }
  // A valid approval of a void after the KOT is recorded with it.
  if (sent && offline.approver) {
    offline.notes.voidApprovedBy = offline.approver.userId;
  }
  return null;
}

/**
 * CQ-8: a partial void sent again, online or from a device: its cancelled
 * part (`cancelledLineId`) is already on the order, split off this line, so
 * the answer is the order as it is and nothing more is cancelled. An id
 * that names another line is refused (409), never reused.
 */
export async function judgeRepeatedPartialVoid(
  tx: Tx,
  input: CancelItemInput,
  existing: LockedOrder,
): Promise<CancelTxResult | null> {
  const partId = input.dto.cancelledLineId?.toLowerCase();
  if (!partId) return null;
  const part = (existing.items as unknown as OrderItem[]).find(
    (i) => i.id === partId,
  );
  if (!part) return null;
  if (part.splitFrom !== input.itemId || part.status !== 'cancelled') {
    throw new ConflictException(
      'That cancelled line id is already used on this order.',
    );
  }
  return alreadyCancelled(tx, input, existing);
}
