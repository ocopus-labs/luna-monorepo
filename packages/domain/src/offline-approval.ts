/**
 * Manager approvals offline (OFF-07, offline-write-brief §9).
 *
 * A manager approves on the cashier's screen with **their own device PIN**
 * on that device (set online, OFF-02c): the PIN is checked natively and
 * never leaves the device, and it is not the server's till PIN. The command
 * then carries `approval: { approverUserId, method: 'device_pin', at }`
 * inside its signature. The same approval covers a STAFF discount above the
 * staff cap, a void after the KOT, cancelling an order the kitchen had or
 * that has a payment, and an OFF-06 payment over a tender cap.
 *
 * The limits come from the signed grant (`caps.approveMaxPct`,
 * `caps.approveMaxAmount`, `limits.approvePerPeriod`). The device refuses
 * above them ("Needs a manager online"); the server re-checks at replay and,
 * for a device that got past them anyway, applies the sale (it was paid) and
 * flags it for the owner.
 *
 * Shared by the device (before capture) and the API (at replay), so both
 * judge a discount with the same numbers. Pure.
 */

import type { OfflineApproval } from './offline-commands';
import type { OfflineCaps, OfflineGrantClaims, OfflineGrantStaff } from './offline-grant';
import { STAFF_MAX_DISCOUNT_PERCENT } from './orders';
import { getRoleRank, USER_ROLES } from './roles';

export const OFFLINE_APPROVAL_METHOD = 'device_pin' as const;

/** What a manager may approve offline on a till (§9). */
export const OFFLINE_APPROVAL_ACTIONS = [
  'discount',
  'void_after_kot',
  'cancel_order',
  'tender_over_cap',
] as const;
export type OfflineApprovalAction = (typeof OFFLINE_APPROVAL_ACTIONS)[number];

/** Shown when no approval can cover it on the device (§9). */
export const OFFLINE_APPROVAL_REFUSED_MESSAGE = 'Needs a manager online';

const PCT_EPS = 0.001;
const MONEY_EPS = 0.005;

const money2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * What a discount takes off and what share of the subtotal that is, the way
 * the order routes price it (`discountAmountOn` in the API): a percentage
 * of the subtotal (at most 100 %), or the fixed value, never more than the
 * subtotal; to the paisa. Nothing comes off an empty bill (0 %).
 */
export function offlineDiscountFigures(
  discount: { type: 'percentage' | 'fixed'; value: number },
  subtotal: number,
): { percent: number; amount: number } {
  const value = Math.max(0, Number(discount.value) || 0);
  const sub = Math.max(0, Number(subtotal) || 0);
  const raw = discount.type === 'percentage' ? (sub * Math.min(100, value)) / 100 : value;
  const amount = money2(Math.min(raw, sub));
  const percent =
    discount.type === 'percentage'
      ? Math.min(100, value)
      : sub > 0
        ? (amount / sub) * 100
        : 0;
  return { percent, amount };
}

export interface OfflineDiscountVerdict {
  percent: number;
  amount: number;
  /** Above the STAFF 20 %: the caps and the per-period count apply. */
  aboveStaff: boolean;
  /** Within the actor's own grant caps (and the period). */
  ownOk: boolean;
  /** Within the approver's caps and the period; null without an approver. */
  approverOk: boolean | null;
  /** What applies: the actor's own caps, or else a valid approver's. */
  within: boolean;
  /** Over the actor's own caps: a manager's approval is needed. */
  needsApproval: boolean;
  /**
   * Why no approval on this device can cover it (over the grant's approval
   * percentage, amount or period limit), or null when one can.
   */
  beyondApproval: 'percent' | 'amount' | 'period' | null;
}

/**
 * Judge an offline discount (§9, §6.7 as built). Up to the STAFF 20 %
 * nothing else applies. Above it the actor's own caps (`discountPct`,
 * `discountMaxAmount`: MANAGER+ only) or a valid approver's caps
 * (`approveMaxPct`, `approveMaxAmount`) bound it, and every discount above
 * 20 % this device gave under the grant counts against
 * `limits.approvePerPeriod` (`usedThisPeriod`, without this one).
 */
export function offlineDiscountVerdict(p: {
  discount: { type: 'percentage' | 'fixed'; value: number };
  subtotal: number;
  actorCaps: Pick<OfflineCaps, 'discountPct' | 'discountMaxAmount'> | null | undefined;
  approverCaps?: Pick<OfflineCaps, 'approveMaxPct' | 'approveMaxAmount'> | null;
  limits: { approveMaxPct: number; approveMaxPerOrder: number; approvePerPeriod: number } | null | undefined;
  usedThisPeriod: number;
}): OfflineDiscountVerdict {
  const { percent, amount } = offlineDiscountFigures(p.discount, p.subtotal);
  const aboveStaff = percent > STAFF_MAX_DISCOUNT_PERCENT + PCT_EPS;
  if (!aboveStaff) {
    return {
      percent,
      amount,
      aboveStaff,
      ownOk: true,
      approverOk: p.approverCaps ? true : null,
      within: true,
      needsApproval: false,
      beyondApproval: null,
    };
  }
  const used = Math.max(0, Number(p.usedThisPeriod) || 0);
  const periodOk = !!p.limits && used + amount <= p.limits.approvePerPeriod + MONEY_EPS;
  const a = p.actorCaps;
  const ownOk =
    !!a &&
    periodOk &&
    percent <= a.discountPct + PCT_EPS &&
    amount <= a.discountMaxAmount + MONEY_EPS;
  const ap = p.approverCaps;
  const approverOk = ap
    ? periodOk && percent <= ap.approveMaxPct + PCT_EPS && amount <= ap.approveMaxAmount + MONEY_EPS
    : null;
  const l = p.limits;
  const beyondApproval: OfflineDiscountVerdict['beyondApproval'] = !l
    ? 'percent'
    : percent > l.approveMaxPct + PCT_EPS
      ? 'percent'
      : amount > l.approveMaxPerOrder + MONEY_EPS
        ? 'amount'
        : !periodOk
          ? 'period'
          : null;
  return {
    percent,
    amount,
    aboveStaff,
    ownOk,
    approverOk,
    within: ownOk || approverOk === true,
    needsApproval: !ownOk,
    beyondApproval,
  };
}

/** A grant entry that may approve offline: MANAGER+ with `approveOffline`. */
export function isOfflineApprover(entry: Pick<OfflineGrantStaff, 'role' | 'caps'> | null | undefined): boolean {
  return (
    !!entry &&
    entry.caps.approveOffline === true &&
    getRoleRank(entry.role) >= getRoleRank(USER_ROLES.MANAGER)
  );
}

/**
 * Who can approve on this device now: people in the grant who may approve
 * (MANAGER+, `approveOffline`) and have a device PIN here, other than the
 * person asking (a manager's own action needs no approval). Display names
 * only.
 */
export function offlineApproverChoices(
  claims: Pick<OfflineGrantClaims, 'staff'>,
  actorUserId: string | null,
  pinUserIds: Iterable<string>,
): Array<Pick<OfflineGrantStaff, 'uid' | 'name' | 'role'>> {
  const withPin = new Set(pinUserIds);
  return claims.staff
    .filter((s) => s.uid !== actorUserId && withPin.has(s.uid) && isOfflineApprover(s))
    .map((s) => ({ uid: s.uid, name: s.name, role: s.role }));
}

/** The approval a command carries (inside its signature). `at` = the device's clock. */
export function offlineApprovalOf(approverUserId: string, atMs: number): OfflineApproval {
  return {
    approverUserId,
    method: OFFLINE_APPROVAL_METHOD,
    at: new Date(atMs).toISOString(),
  };
}
