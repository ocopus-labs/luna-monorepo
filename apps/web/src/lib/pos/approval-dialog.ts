import { m } from '@ocopus/i18n/messages';

/** What a manager approves at the till (QA P1-7, CQ-11). */
export type ApprovalKind = 'discount' | 'void_after_kot' | 'cancel_order';

/** An approver as the picker lists them (`GET …/manager-pin/approvers`). */
export interface PickableApprover {
  readonly memberId: string;
  readonly locked: boolean;
}

/**
 * RE-4: who the picker starts on. A choice that can still approve stays;
 * otherwise the only approver who can approve right now (not locked) is
 * picked for the cashier, so "Approve" never fails with "Choose who is
 * approving" when there is nobody else to choose. Two or more: no default.
 */
export function preselectApprover(list: readonly PickableApprover[], current: string): string {
  const open = list.filter((a) => !a.locked);
  if (open.some((a) => a.memberId === current)) return current;
  return open.length === 1 ? open[0]!.memberId : '';
}

/**
 * R-5: what the cashier reads when no manager has a PIN, in the words of
 * what they were doing (a void is not a discount).
 */
export function noPinMessage(kind: ApprovalKind): string {
  if (kind === 'void_after_kot') return m.pos_approval_no_pin_body_void();
  if (kind === 'cancel_order') return m.pos_approval_no_pin_body_cancel();
  return m.pos_approval_no_pin_body();
}

/** What a remote request's refusal says (a discount, or the void or cancel). */
export function remoteDeniedMessage(kind: ApprovalKind, by: string | null): string {
  if (kind === 'discount') {
    return by ? m.pos_remote_denied_by({ name: by }) : m.pos_remote_denied();
  }
  return by ? m.pos_remote_denied_by_action({ name: by }) : m.pos_remote_denied_action();
}
