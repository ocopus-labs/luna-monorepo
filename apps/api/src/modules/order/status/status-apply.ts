// CH-5b: the change applied to the locked row in memory: timestamps, the
// order's own audit trail, the lines, and (on accept) its ready-to-serve
// lines. The objects are the row's own, so the write stores them as they are.
import { deriveOrderStatus as deriveStatusFromLines } from '@ocopus/domain';
import type {
  OrderAuditEntry,
  OrderItem,
  OrderTimestamps,
} from '../interfaces';
import type {
  CancelMarks,
  OrderStatusDeps,
  StatusPlan,
  StatusRequest,
  StatusStep,
} from '../interfaces/order-status.interface';
import { isAccept, isCancel } from './status-facts';
import {
  closeUnpaidDetail,
  requestedDetail,
  settledTrigger,
} from './status-details';

/** A staff reject (BE-OO-28 `repeatRejectedDevice`, BE-OO-29 spam). */
function stampReject(marks: CancelMarks, step: StatusStep): void {
  marks.rejectedAt = step.now;
  if (step.req.spamReject) marks.rejectedAsSpam = true;
}

function stampPublicCancel(marks: CancelMarks, step: StatusStep): void {
  marks.cancelledBy = step.req.customerCancel ? 'customer' : 'system';
  if (step.req.expireUnpaid) marks.expiredAt = step.now;
}

function stampCancel(timestamps: OrderTimestamps, step: StatusStep): void {
  const marks = timestamps as CancelMarks;
  marks.cancelledAt = step.now;
  if (step.req.opts.decision === 'reject') stampReject(marks, step);
  if (step.req.publicCancel) stampPublicCancel(marks, step);
}

/** Kitchen done is stamped on its own, closed or not. */
function stampDone(timestamps: OrderTimestamps, step: StatusStep): void {
  if (step.plan.kitchenDone) timestamps.servingAt = step.now;
  if (step.plan.target === 'completed') timestamps.completedAt = step.now;
}

const isDoneTarget = (plan: StatusPlan) =>
  plan.target === 'serving' || plan.target === 'completed';

function stampTimestamps(timestamps: OrderTimestamps, step: StatusStep): void {
  const status = step.req.dto.status;
  if (isAccept(step.req, step.existing)) {
    timestamps.confirmedAt = step.now;
  } else if (status === 'preparing') {
    timestamps.preparingAt = step.now;
  } else if (status === 'ready') {
    timestamps.readyAt = step.now;
  } else if (isDoneTarget(step.plan)) {
    stampDone(timestamps, step);
  } else if (status === 'cancelled') {
    stampCancel(timestamps, step);
  }
}

const deliveryTrigger = (req: StatusRequest) =>
  req.deliveryMove ? { trigger: `delivery_${req.deliveryMove}` } : {};

/** OFF-07: a manager's device-PIN approval the server accepted. */
function offlineApprovalDetail(step: StatusStep) {
  const approvedBy = step.req.offline?.notes.cancelApprovedBy;
  if (!isCancel(step.req) || approvedBy === undefined) return {};
  return { approvedBy, approval: 'offline_device_pin' };
}

/** QA P1-7: a manager's till-PIN approval. */
const managerApprovalDetail = (step: StatusStep) =>
  step.cancelApprovedBy
    ? { approvedBy: step.cancelApprovedBy, approval: 'manager_pin' }
    : {};

function statusAuditEntry(step: StatusStep): OrderAuditEntry {
  return {
    action: `order.status_${step.plan.target}`,
    performedBy: step.req.performer,
    performedAt: step.now,
    details: {
      reason: step.req.dto.reason,
      previousStatus: step.existing.status,
      ...requestedDetail(step),
      ...closeUnpaidDetail(step.plan),
      ...settledTrigger(step.req),
      ...deliveryTrigger(step.req),
      ...offlineApprovalDetail(step),
      ...managerApprovalDetail(step),
    },
  };
}

const isLive = (item: OrderItem) => item.status !== 'cancelled';
const isReady = (item: OrderItem) => item.status === 'ready';
const isOpenLine = (item: OrderItem) =>
  item.status !== 'cancelled' && item.status !== 'served';

function serveLines(items: OrderItem[], which: (i: OrderItem) => boolean) {
  for (const item of items.filter(which)) item.status = 'served';
}

/** The kitchen had started it: what it used is waste (D3). */
function cancelLines(items: OrderItem[], deps: OrderStatusDeps): void {
  for (const item of items.filter(isOpenLine)) {
    if (deps.kitchenStarted(item)) item.cancelledAfterPrep = true;
    item.status = 'cancelled';
  }
}

/**
 * Lines follow the move. Kitchen done serves every live line (the kitchen
 * says it is all out); a close serves only what was ready, never a line the
 * kitchen didn't make (QA P2-4).
 */
function moveLines(
  items: OrderItem[],
  step: StatusStep,
  deps: OrderStatusDeps,
): void {
  if (step.plan.kitchenDone) serveLines(items, isLive);
  else if (step.plan.target === 'completed') serveLines(items, isReady);
  else if (isCancel(step.req)) cancelLines(items, deps);
}

const waitsToServe = (item: OrderItem) =>
  Boolean(item.readyToServe) && item.status === 'pending';

/**
 * Accepting a QR / online order releases its ready-to-serve lines: they
 * waited with the order and are `ready` now (never before staff approve).
 * An order of only those is `ready` straight away. Returns the status to
 * write.
 */
function releaseReadyToServe(
  items: OrderItem[],
  step: StatusStep,
  trail: { timestamps: OrderTimestamps; auditTrail: OrderAuditEntry[] },
): string {
  if (!isAccept(step.req, step.existing)) return step.plan.target;
  for (const item of items.filter(waitsToServe)) item.status = 'ready';
  const derived = deriveStatusFromLines(
    items,
    'active',
    step.existing.orderType,
  );
  if (derived !== 'ready') return step.plan.target;
  trail.timestamps.readyAt = step.now;
  trail.auditTrail.push({
    action: 'order.auto_status_ready',
    performedBy: 'system',
    performedAt: step.now,
    details: { trigger: 'ready_to_serve', previousStatus: 'active' },
  });
  return 'ready';
}

/** Applies the change to the row in memory; returns the status to write. */
export function applyStatusChange(
  step: StatusStep,
  deps: OrderStatusDeps,
): string {
  const timestamps = step.existing.timestamps as unknown as OrderTimestamps;
  const auditTrail = step.existing.auditTrail as unknown as OrderAuditEntry[];
  stampTimestamps(timestamps, step);
  auditTrail.push(statusAuditEntry(step));
  const items = step.existing.items as unknown as OrderItem[];
  moveLines(items, step, deps);
  return releaseReadyToServe(items, step, { timestamps, auditTrail });
}
