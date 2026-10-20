/**
 * When a till action needs a manager (QA P1-7): one rule for online and
 * offline (OFF-07, offline-write-brief §9).
 *
 * - **Void after the KOT**: cancelling a line the kitchen already knows about
 *   (a KOT listed it, or the kitchen started it) needs MANAGER+. A line the
 *   kitchen never heard of is just a correction.
 * - **Cancel an order** the kitchen has (any line known to it) or that has a
 *   payment on it needs MANAGER+.
 *
 * Below MANAGER the till asks for a manager's approval on the same screen:
 * online, the manager's till PIN (`POST …/manager-approvals` with an
 * `action`, a two-minute single-use token bound to the order); offline, the
 * manager's own device PIN (`offlineApprovalOf`). The API enforces it either
 * way: online with 403 `MANAGER_APPROVAL_REQUIRED`, offline at replay.
 *
 * Pure; the device and the API both call it.
 */

import { getRoleRank, USER_ROLES } from './roles';

/** Actions a manager approves with a PIN token besides a discount. */
export const ORDER_APPROVAL_ACTIONS = ['void_after_kot', 'cancel_order'] as const;
export type OrderApprovalAction = (typeof ORDER_APPROVAL_ACTIONS)[number];

/** Every action a manager approval token can be issued for. */
export const MANAGER_APPROVAL_ACTIONS = ['discount', ...ORDER_APPROVAL_ACTIONS] as const;
export type ManagerApprovalAction = (typeof MANAGER_APPROVAL_ACTIONS)[number];

export function isOrderApprovalAction(v: unknown): v is OrderApprovalAction {
  return typeof v === 'string' && (ORDER_APPROVAL_ACTIONS as readonly string[]).includes(v);
}

/**
 * MANAGER and above act on their own. `null` / unknown roles count as below
 * (fail closed); callers with no actor at all (system paths) don't ask.
 */
export function actsAsManager(role: string | null | undefined): boolean {
  return !!role && getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER);
}

/**
 * A void needs a manager's approval: the line went to the kitchen and the
 * actor may not void after the KOT themselves (`mayVoidAfterKot`: MANAGER+
 * online, the grant's `caps.voidAfterKot` offline).
 */
export function voidNeedsApproval(p: { sentToKitchen: boolean; mayVoidAfterKot: boolean }): boolean {
  return p.sentToKitchen && !p.mayVoidAfterKot;
}

/**
 * A cancel needs a manager's approval: the kitchen has the order or money
 * was taken on it, and the actor is below MANAGER.
 */
export function cancelNeedsApproval(p: { sentToKitchen: boolean; paid: boolean; isManager: boolean }): boolean {
  return (p.sentToKitchen || p.paid) && !p.isManager;
}

/** The approval an action needs, or null: one entry point for both rules. */
export function orderActionApproval(p: {
  action: 'void' | 'cancel';
  role: string | null | undefined;
  sentToKitchen: boolean;
  paid?: boolean;
}): OrderApprovalAction | null {
  const isManager = actsAsManager(p.role);
  if (p.action === 'void') {
    return voidNeedsApproval({ sentToKitchen: p.sentToKitchen, mayVoidAfterKot: isManager })
      ? 'void_after_kot'
      : null;
  }
  return cancelNeedsApproval({ sentToKitchen: p.sentToKitchen, paid: p.paid === true, isManager })
    ? 'cancel_order'
    : null;
}
