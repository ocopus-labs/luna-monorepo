import { APPROVAL_REMINDER_MS } from '@ocopus/domain/browser';

/**
 * What the approval alerts do for one change of the waiting count, or one
 * reminder tick (ORD-FR-49; CQ-12). Pure, so the rules are tested apart
 * from the toast and the sound:
 *
 *  - the first count this page load knows: above 0 says how many wait
 *    (`waiting`), so a page opened with orders already waiting isn't silent;
 *  - a rise later: the new ones (`new`);
 *  - a reminder tick while any wait: how many wait (`waiting`);
 *  - a fall, no change, or nothing waiting: nothing.
 *
 * The chime follows the device mute; the toast doesn't (mute is a sound
 * setting), but it is skipped on the Approval tab, which already lists them.
 */
export type ApprovalToast =
  | { readonly kind: 'waiting'; readonly count: number }
  | { readonly kind: 'new'; readonly added: number };

export interface ApprovalAlert {
  readonly chime: boolean;
  readonly toast: ApprovalToast | null;
}

export interface AlertContext {
  readonly muted: boolean;
  readonly onApprovalPage: boolean;
}

const NONE: ApprovalAlert = { chime: false, toast: null };

function alert(toast: ApprovalToast, ctx: AlertContext): ApprovalAlert {
  return { chime: !ctx.muted, toast: ctx.onApprovalPage ? null : toast };
}

/** A new count from the server: `previous` is null until this page load knew one. */
export function countAlert(
  previous: number | null,
  total: number | null,
  ctx: AlertContext,
): ApprovalAlert {
  if (total === null || total <= 0) return NONE;
  if (previous === null) return alert({ kind: 'waiting', count: total }, ctx);
  if (total > previous) return alert({ kind: 'new', added: total - previous }, ctx);
  return NONE;
}

/** A reminder tick: only while something waits. */
export function reminderAlert(count: number | null, ctx: AlertContext): ApprovalAlert {
  return count !== null && count > 0 ? alert({ kind: 'waiting', count }, ctx) : NONE;
}

/**
 * Every `ms` (60 s), the reminder for whatever waits then; returns the stop.
 * Reads the count and context at each tick, so a count that drops to 0 stops
 * the reminders without restarting the timer.
 */
export function startApprovalReminder(
  read: () => { count: number | null; ctx: AlertContext },
  fire: (alert: ApprovalAlert) => void,
  ms: number = APPROVAL_REMINDER_MS,
): () => void {
  const id = setInterval(() => {
    const { count, ctx } = read();
    const next = reminderAlert(count, ctx);
    if (next.chime || next.toast) fire(next);
  }, ms);
  return () => clearInterval(id);
}
