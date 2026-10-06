import type { PresentedError } from '@ocopus/client-core';

/**
 * The text for a form-level error. Rate limits get one consistent sentence
 * with the live countdown (PRD 00 §7.2); any other message is shown as the
 * server or handler wrote it, ending in a full stop.
 */
export function alertText(error: PresentedError, remainingSeconds: number): string {
  if (error.kind === 'rate-limited') {
    return remainingSeconds > 0
      ? `Too many attempts. Try again in ${remainingSeconds} s.`
      : 'Too many attempts. You can try again now.';
  }
  const text = error.message.trim();
  return /[.!?)]$/.test(text) ? text : `${text}.`;
}
