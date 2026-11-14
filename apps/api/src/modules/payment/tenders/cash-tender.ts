import type { BusinessId, OrderId, PaymentId, UserId } from '@ocopus/domain';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import { roundMoney } from 'src/lib/payments';
import type { CashTransaction } from 'src/modules/cash-drawer';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type {
  CashDrawerPort,
  PaymentRequestContext,
  Tx,
} from './payment-tx.types';

/** MANAGER+ (may record late cash). */
export function isManager(role: string | null | undefined): boolean {
  return getRoleRank(role ?? '') >= getRoleRank(USER_ROLES.MANAGER);
}

/** QA P0-3: cash with no drawer open (a business that keeps drawers). */
export function drawerClosedForCash(canRecordLate: boolean): ConflictException {
  return new ConflictException({
    code: 'CASH_DRAWER_CLOSED',
    message:
      'No cash drawer is open. Open the drawer, then take the cash, so it is in the count.',
    details: { canRecordLate },
  });
}

/** QA P0-3: only MANAGER+ may record cash into a drawer already closed. */
export function lateCashNeedsManager(): ForbiddenException {
  return new ForbiddenException({
    code: 'LATE_CASH_REQUIRES_MANAGER',
    message:
      'Only a manager can record cash into a drawer that is already closed.',
  });
}

/** What a payment says was handed over. */
export interface CashHandedOver {
  method: string;
  amount: number;
  cashReceived?: number | null;
}

/**
 * CH-FX1: the change from the cash handed over (a cash tip comes out of it),
 * rounded to the paisa; negative when it falls short. `null` when no amount
 * was stated: absent or 0 (the till sends none for "exact"; an empty keypad
 * is never sent as 0), so the cash covers the tender exactly. Single, split
 * and instant-sale payments all judge cash through here.
 */
export function cashChangeOf(
  cashReceived: number | null | undefined,
  amount: number,
  tip = 0,
): number | null {
  if (!cashReceived) return null;
  return roundMoney(cashReceived - amount - tip);
}

/** Stated cash that doesn't cover the tender (and its tip). */
export function cashFallsShort(dto: CashHandedOver, tip = 0): boolean {
  if (dto.method !== 'cash') return false;
  return (cashChangeOf(dto.cashReceived, dto.amount, tip) ?? 0) < 0;
}

/**
 * The change for a cash payment (a cash tip comes out of what was handed
 * over); 0 for anything else or when nothing was handed over.
 */
export function cashChangeFor(dto: CashHandedOver, tip: number): number {
  if (dto.method !== 'cash') return 0;
  const change = cashChangeOf(dto.cashReceived, dto.amount, tip) ?? 0;
  if (change < 0) {
    throw new BadRequestException('Cash received is less than payment amount');
  }
  return change;
}

/** A cash request: the business, a late-cash ask and who asks. */
export interface CashRequest {
  businessId: BusinessId;
  lateCash: boolean | undefined;
  context?: PaymentRequestContext;
}

/**
 * QA P0-3 / CQ-3: refuse cash taken online when the business needs a drawer
 * for cash (`usesDrawers`: the `cashDrawerRequired` setting, required by
 * default, so a brand-new business too) and none is open, before anything
 * is written. A MANAGER+ asking for late cash passes (the transaction puts
 * it in the most recent session); a STAFF asking for it is refused. Only a
 * business whose owner opted out takes cash with no drawer.
 */
export async function assertDrawerReadyForCash(
  drawer: CashDrawerPort,
  req: CashRequest,
): Promise<void> {
  const manager = isManager(roleOf(req));
  if (lateCashAsked(req, manager)) return;
  if (await drawer.hasOpenSession(req.businessId)) return;
  if (!(await drawer.usesDrawers(req.businessId))) return;
  throw drawerClosedForCash(await mayOfferLateCash(drawer, req, manager));
}

/**
 * CQ-3: late cash lands in the most recent session, so it is offered only
 * to a MANAGER+ of a business that has one (a brand-new business has
 * nowhere to put it: the cashier opens the drawer instead).
 */
async function mayOfferLateCash(
  drawer: CashDrawerPort,
  req: CashRequest,
  manager: boolean,
): Promise<boolean> {
  return manager && (await drawer.hasDrawerHistory(req.businessId));
}

function roleOf(req: CashRequest): string | undefined {
  return req.context?.actorRole;
}

/** Late cash was asked for: only a MANAGER+ may (else 403). */
function lateCashAsked(req: CashRequest, manager: boolean): boolean {
  if (!req.lateCash) return false;
  if (!manager) throw lateCashNeedsManager();
  return true;
}

/** Where a cash payment landed in the drawer. */
export interface DrawerLanding {
  recorded: boolean;
  lateSessionId?: string;
}

/**
 * A manager's late cash or a rider's collection may land as late cash
 * (QA-5: money already taken; the LATE_CASH audit row names the session).
 */
function mayLandLate(req: CashRequest): boolean {
  return (
    (!!req.lateCash && isManager(roleOf(req))) || !!req.context?.riderCollection
  );
}

/** The late-cash landing; null when it found nowhere for staff cash. */
async function landAsLateCash(
  drawer: CashDrawerPort,
  tx: Tx,
  req: CashRequest,
  entry: CashTransaction,
): Promise<DrawerLanding | null> {
  const landed = await drawer.recordLateCash(req.businessId, entry, tx);
  if (landed.outcome === 'open') return { recorded: true };
  if (landed.outcome === 'late') {
    return { recorded: true, lateSessionId: landed.sessionId };
  }
  if (req.context?.riderCollection) return { recorded: false };
  return null;
}

/**
 * QA P0-3: put a cash payment in the open drawer, in the payment's
 * transaction (under the drawer lock, so a close can't slip between). With
 * none open: a business that opted out of drawers records no drawer (CQ-3;
 * before CQ-3 so did every business that had never opened one); otherwise a
 * MANAGER+ asking for `lateCash` gets it recorded as late cash in the most
 * recent session (OFF-06's path: its expected amount and variance
 * recomputed), and anyone else is refused (409 `CASH_DRAWER_CLOSED`), which
 * rolls the payment back.
 */
export async function cashIntoDrawer(
  drawer: CashDrawerPort,
  tx: Tx,
  req: CashRequest,
  entry: CashTransaction,
): Promise<DrawerLanding> {
  if (await drawer.recordTransaction(req.businessId, entry, tx)) {
    return { recorded: true };
  }
  if (!(await drawer.usesDrawers(req.businessId, tx))) {
    return { recorded: false };
  }
  if (mayLandLate(req)) {
    const landed = await landAsLateCash(drawer, tx, req, entry);
    if (landed) return landed;
    // Late cash found no session at all: don't offer it again.
    if (req.lateCash) throw drawerClosedForCash(false);
  }
  throw await closedDrawerRefusal(drawer, req);
}

/** No drawer took the cash: 403 for STAFF late cash, else 409. */
async function closedDrawerRefusal(
  drawer: CashDrawerPort,
  req: CashRequest,
): Promise<Error> {
  const manager = isManager(roleOf(req));
  if (req.lateCash && !manager) return lateCashNeedsManager();
  return drawerClosedForCash(await mayOfferLateCash(drawer, req, manager));
}

/** One cash payment as the drawer records it. */
export interface CashTender {
  businessId: BusinessId;
  staffId: UserId;
  orderId: OrderId;
  orderNumber: string;
  paymentId: PaymentId;
  amount: number;
  tip: number;
  lateCash: boolean | undefined;
  context?: PaymentRequestContext;
  offline?: OfflineContext;
  offlineCash: boolean;
}

/** The drawer outcome of a payment (undefined = not cash). */
export interface CashTenderOutcome {
  drawerRecorded?: boolean;
  lateCashSessionId?: string;
}

/** QA P0-5: a cash tip is in the drawer too (reported apart). */
function drawerAmount(c: CashTender): Pick<CashTransaction, 'amount' | 'tip'> {
  return {
    amount: roundMoney(c.amount + c.tip),
    ...(c.tip > 0 && { tip: c.tip }),
  };
}

/** Cash taken offline by a device whose clock can choose a session. */
function offlineCashWithTrustedClock(c: CashTender): boolean {
  return c.offlineCash && !c.offline.flags.has('clock_suspect');
}

/**
 * OFF-06 (brief §8.3, BE-OFF-10): cash taken offline goes to the session
 * that was open when it was taken; a session closed since gets it as late
 * cash (its expected amount and variance recomputed); none open then = in
 * no drawer. Both are flagged.
 */
async function recordOfflineCashTender(
  drawer: CashDrawerPort,
  tx: Tx,
  c: CashTender,
): Promise<CashTenderOutcome> {
  const offline = c.offline;
  const landed = await drawer.recordOfflineCash(
    c.businessId,
    {
      id: c.paymentId,
      type: 'payment',
      ...drawerAmount(c),
      orderId: c.orderId,
      orderNumber: c.orderNumber,
      paymentId: c.paymentId,
      description: `Cash payment for order ${c.orderNumber}`,
      performedBy: c.staffId,
      performedAt: offline.capturedAt.toISOString(),
    },
    offline.capturedAt,
    tx,
  );
  if (landed.outcome !== 'open') {
    offline.flags.add('late_cash');
    offline.notes.lateCash = {
      outcome: landed.outcome,
      ...(landed.sessionId && { sessionId: landed.sessionId }),
    };
  }
  return { drawerRecorded: landed.outcome !== 'none' };
}

/** The drawer entry of cash taken now (or synced from a device). */
function cashEntry(c: CashTender): CashTransaction {
  const rider = c.context?.riderCollection;
  return {
    id: c.paymentId,
    type: 'payment',
    ...drawerAmount(c),
    orderId: c.orderId,
    orderNumber: c.orderNumber,
    paymentId: c.paymentId,
    description: rider
      ? `Cash collected by the rider for order ${c.orderNumber}`
      : `Cash payment for order ${c.orderNumber}`,
    performedBy: c.staffId || 'rider',
    performedAt: (c.offline?.capturedAt ?? new Date()).toISOString(),
  };
}

/**
 * Cash taken now, or synced from a device: a synced command is money
 * already taken (never refused; a suspect device clock can't choose a
 * session, so that cash goes to the session open now, flagged); cash taken
 * online goes through {@link cashIntoDrawer}.
 */
async function recordCashNow(
  drawer: CashDrawerPort,
  tx: Tx,
  c: CashTender,
): Promise<CashTenderOutcome> {
  if (c.offlineCash) c.offline.flags.add('late_cash');
  const entry = cashEntry(c);
  if (c.offline) {
    return {
      drawerRecorded: await drawer.recordTransaction(c.businessId, entry, tx),
    };
  }
  const landed = await cashIntoDrawer(drawer, tx, c, entry);
  return {
    drawerRecorded: landed.recorded,
    lateCashSessionId: landed.lateSessionId,
  };
}

/**
 * Cash goes into the drawer in the payment's transaction (ORD-21).
 * BE-FIN-24: `drawerRecorded` says when there was no drawer to put it in;
 * nothing for a payment that isn't cash.
 */
export async function recordCashTender(
  drawer: CashDrawerPort,
  tx: Tx,
  c: CashTender & { method: string },
): Promise<CashTenderOutcome> {
  if (offlineCashWithTrustedClock(c)) {
    return recordOfflineCashTender(drawer, tx, c);
  }
  if (c.method === 'cash') return recordCashNow(drawer, tx, c);
  return {};
}
