import type { BusinessId } from '@ocopus/domain';
import { OFFLINE_SYNC_TENDERS, offlineTenderCapCheck } from '@ocopus/domain';
import { roundMoney } from 'src/lib/payments';
import {
  offlineCapUsed,
  type OfflineContext,
} from 'src/lib/sync/offline-context';
import type { RiderCollection, Tx } from './payment-tx.types';
import { offlineCashPayability, type PayableOrder } from './payability';

/**
 * OFF-03a/OFF-06: money a till took offline (cash in the drawer, a card on
 * the terminal, UPI on the QR) was really taken: it is always recorded
 * (never refused for the balance), see `offlineCashPayability`.
 */
export function isOfflineMoney(
  offline: OfflineContext | undefined,
  method: string,
): boolean {
  return (
    !!offline &&
    !offline.online &&
    (OFFLINE_SYNC_TENDERS as readonly string[]).includes(method)
  );
}

/** How an offline payment lands on the locked order's bill. */
export interface OfflineLanding {
  balanceDue: number;
  applied: number;
  touchOrder: boolean;
}

/**
 * OFF-03a: offline money is applied up to the server's bill. More than that
 * (re-priced, paid twice by two tills, voided meanwhile): the excess is
 * owed back, flagged.
 */
export function landOfflineMoney(
  offline: OfflineContext,
  order: PayableOrder,
  amount: number,
): OfflineLanding {
  const p = offlineCashPayability(order, amount);
  if (p.excess > 0.005) {
    offline.flags.add('overpaid_offline');
    offline.notes.overpaid = {
      amount,
      applied: p.applied,
      excess: p.excess,
    };
  }
  return {
    balanceDue: p.balanceDue,
    applied: p.applied,
    touchOrder: p.touchOrder,
  };
}

export type PaymentVerification = 'manual' | 'unverified' | null;

/** OFF-06 (§8.1, §8.2): how money taken offline is checked later. */
function offlineVerification(method: string): PaymentVerification {
  if (method === 'card') return 'manual';
  if (method === 'upi') return 'unverified';
  return null;
}

/** The facts the verification of a payment is decided from. */
export interface VerificationFacts {
  method: string;
  offlineMoney: boolean;
  rider?: RiderCollection;
  offline?: OfflineContext;
}

/**
 * OFF-06 (§8.1, §8.2): a card on a standalone terminal is checked against
 * the terminal's settlement (`manual`); UPI on a static QR counts toward
 * the order until a manager confirms it (`unverified`). QA-5: UPI a rider
 * took at the door (to the restaurant's QR) is checked by a manager the
 * same way. An unverified UPI on a synced command is flagged for review.
 */
export function paymentVerification(f: VerificationFacts): PaymentVerification {
  const verification = f.offlineMoney
    ? offlineVerification(f.method)
    : riderUpiVerification(f);
  if (verification === 'unverified' && f.offline) {
    f.offline.flags.add('upi_unverified');
  }
  return verification;
}

function riderUpiVerification(f: VerificationFacts): PaymentVerification {
  return f.rider && f.method === 'upi' ? 'unverified' : null;
}

/** A synced payment counted against the device's offline caps. */
export interface OfflineCapCharge {
  businessId: BusinessId;
  method: string;
  amount: number;
}

/**
 * ORD-3: an instant sale's earlier tenders count too (they ride the same
 * command, whose row is written once, at the end). Its row holds one cap: a
 * discount above STAFF keeps `cap_*`, and the takings ride
 * `result.takings`, which `offlineCapUsed` adds to the cash bucket.
 */
function discountHoldsCap(o: OfflineContext): boolean {
  return !!o.cap && o.cap.bucket !== 'cash';
}

function runningTakings(o: OfflineContext): number {
  if (discountHoldsCap(o)) return o.takings ?? 0;
  return o.cap?.bucket === 'cash' ? o.cap.amount : 0;
}

/** Who covers a payment over a cap: an approver, or a MANAGER's own grant. */
function capAuthoriser(o: OfflineContext): string | null {
  if (o.approver) return o.approver.userId;
  return o.grantStaff?.caps.approveOffline ? o.actor.userId : null;
}

/**
 * OFF-03a/OFF-06 (§8.1): money taken offline (cash + card + UPI) counts
 * against the device's cap for this offline period (the grant in force),
 * and a UPI payment against the per-payment cap. Above a cap the money is
 * still recorded (the guest paid): a MANAGER on the device (their grant
 * entry may approve) or a valid offline approval covers it; otherwise the
 * manager sees a flag.
 */
export async function chargeOfflineCaps(
  tx: Tx,
  o: OfflineContext,
  c: OfflineCapCharge,
): Promise<void> {
  const limits = capLimits(o);
  const running = runningTakings(o);
  const used = roundMoney(
    (await offlineCapUsed(tx, c.businessId, o, 'cash')) + running,
  );
  const caps = offlineTenderCapCheck({
    method: c.method,
    amount: c.amount,
    usedThisPeriod: used,
    limits,
  });
  const authorisedBy = capAuthoriser(o);
  if (caps.overPeriod) {
    o.notes.cashOverCap = {
      cap: limits.cashPerPeriod,
      usedThisPeriod: used,
      ...approvedBy(authorisedBy),
    };
    flagUnlessAuthorised(o, authorisedBy, 'cash_over_offline_cap');
  }
  if (caps.overUpiTxn) {
    o.notes.upiOverCap = {
      cap: limits.upiPerTxn,
      ...approvedBy(authorisedBy),
    };
    flagUnlessAuthorised(o, authorisedBy, 'upi_over_offline_cap');
  }
  addToRunningCap(o, running, c.amount);
}

/** The grant's offline limits (0 = none set). */
interface OfflineCapLimits {
  cashPerPeriod: number;
  upiPerTxn: number;
}

function capLimits(o: OfflineContext): OfflineCapLimits {
  const limits = o.grant?.claims.limits;
  return {
    cashPerPeriod: limits?.cashPerPeriod ?? 0,
    upiPerTxn: limits?.upiPerTxn ?? 0,
  };
}

function approvedBy(authorisedBy: string | null) {
  return authorisedBy ? { approvedBy: authorisedBy } : {};
}

function flagUnlessAuthorised(
  o: OfflineContext,
  authorisedBy: string | null,
  flag: 'cash_over_offline_cap' | 'upi_over_offline_cap',
): void {
  if (!authorisedBy) o.flags.add(flag);
}

function addToRunningCap(
  o: OfflineContext,
  running: number,
  amount: number,
): void {
  if (discountHoldsCap(o)) o.takings = roundMoney(running + amount);
  else o.cap = { bucket: 'cash', amount: roundMoney(running + amount) };
}
