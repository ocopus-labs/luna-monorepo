// CH-5b: the rules a status change must pass, checked in this order on the
// row read under its lock (so two terminals completing at once: the second
// sees `completed` and is refused, and stock moves once, ORD-14).
import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  DIRECT_ORDER_TRANSITIONS,
  orderFlowOf,
  type OrderStatus,
} from '@ocopus/domain';
import { tableHasAcceptedPartyLocked } from 'src/lib/tables/table-release.util';
import { ORDER_STATUS_TRANSITIONS } from '../config/order.config';
import {
  approvalRequiresManager,
  canDecidePendingOrder,
} from '../order-approval-access';
import type {
  LockedOrder,
  StatusRequest,
  Tx,
} from '../interfaces/order-status.interface';
import { isAccept, isCancel, orderMark } from './status-facts';
import { assertPublicCancelAllowed } from './status-public-cancel';

/** Accept/reject: the order must still be waiting (a second manager lost). */
function assertNotDecided(req: StatusRequest, existing: LockedOrder): void {
  if (!req.opts.decision || existing.status === 'pending_approval') return;
  throw new ConflictException({
    code: 'ORDER_ALREADY_DECIDED',
    message:
      existing.status === 'cancelled'
        ? 'This order was already rejected.'
        : 'This order was already accepted.',
    details: { status: existing.status },
  });
}

function assertNotSameStatus(req: StatusRequest, existing: LockedOrder): void {
  if (existing.status === req.dto.status) {
    throw new ConflictException(`Order is already ${req.dto.status}`);
  }
}

/**
 * BE-44: a manager is rejecting this order and its money is on the way back
 * through the gateway; it can't be accepted meanwhile.
 */
function assertNotBeingRejected(
  req: StatusRequest,
  existing: LockedOrder,
): void {
  if (!isAccept(req, existing) || !orderMark(existing, 'rejectingAt')) return;
  throw new ConflictException({
    code: 'ORDER_ALREADY_DECIDED',
    message:
      'This order is being rejected and its payment refunded. It can no longer be accepted.',
    details: { status: existing.status, rejecting: true },
  });
}

/** QA P2-10: only a waiting table-QR order is auto-accepted. */
const autoAcceptDecided = (req: StatusRequest, existing: LockedOrder) =>
  existing.status !== 'pending_approval' ||
  existing.orderSource !== 'customer_qr' ||
  req.dto.status !== 'active';

/** The table still has a party staff accepted (under a lock on the table). */
async function tablePartyAccepted(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
): Promise<boolean> {
  if (!existing.tableId) return false;
  return tableHasAcceptedPartyLocked(tx, req.businessId, existing.tableId);
}

/**
 * BE-29 / BE-QR-04: payment never gates an accept. QA-3 follow-up: the
 * "staff already accepted this party" check the QR place ran before the
 * order existed is repeated here, under the order lock and a lock on the
 * table, so a bill closing in between can't let a new party's first order
 * skip the queue. When it no longer holds the order waits for staff (the
 * caller catches this).
 */
async function assertAutoAcceptHolds(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
): Promise<void> {
  if (!req.autoAccept) return;
  if (autoAcceptDecided(req, existing)) {
    throw new ConflictException({
      code: 'ORDER_ALREADY_DECIDED',
      message: 'This order was already decided.',
      details: { status: existing.status },
    });
  }
  if (await tablePartyAccepted(tx, req, existing)) return;
  throw new ConflictException({
    code: 'ORDER_ALREADY_DECIDED',
    message:
      'The table’s party changed before this order could be accepted; it waits for staff.',
    details: { status: existing.status, autoAccept: false },
  });
}

/** A staff decision on a waiting order (not the customer, a sweep or an auto-accept). */
const staffDecides = (req: StatusRequest, existing: LockedOrder) =>
  existing.status === 'pending_approval' &&
  !req.publicCancel &&
  !req.autoAccept;

/** BE-29 / BE-QR-04: table-QR dine-in by STAFF+, online by MANAGER+; never ACCOUNTANT. */
function assertMayDecide(req: StatusRequest, existing: LockedOrder): void {
  if (!staffDecides(req, existing)) return;
  if (!canDecidePendingOrder(req.actor?.role, existing)) {
    throw approvalRequiresManager();
  }
}

/** ORD-1: a `direct`-flow type (counter, service) has its own table (active → completed). */
function assertTransitionAllowed(
  req: StatusRequest,
  existing: LockedOrder,
): void {
  const allowed: readonly string[] | undefined =
    orderFlowOf(existing.orderType) === 'direct'
      ? DIRECT_ORDER_TRANSITIONS[existing.status as OrderStatus]
      : ORDER_STATUS_TRANSITIONS[existing.status];
  if (!allowed || allowed.includes(req.dto.status)) return;
  throw new BadRequestException(
    `Cannot transition order from '${existing.status}' to '${req.dto.status}'`,
  );
}

/**
 * A recalled order was already completed (stock used, loyalty earned): it
 * goes back out by completing it again, never by a cancel.
 */
function assertNotRecalledCancel(
  req: StatusRequest,
  existing: LockedOrder,
): void {
  if (!isCancel(req) || !orderMark(existing, 'recalledAt')) return;
  throw new ConflictException({
    code: 'ORDER_RECALL_NOT_ALLOWED',
    message:
      'This order was recalled after it was completed. Complete it again instead of cancelling it.',
    details: { status: existing.status },
  });
}

export async function assertStatusChangeAllowed(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
): Promise<void> {
  assertNotDecided(req, existing);
  await assertPublicCancelAllowed(tx, req, existing);
  assertNotSameStatus(req, existing);
  assertNotBeingRejected(req, existing);
  await assertAutoAcceptHolds(tx, req, existing);
  assertMayDecide(req, existing);
  assertTransitionAllowed(req, existing);
  assertNotRecalledCancel(req, existing);
}
