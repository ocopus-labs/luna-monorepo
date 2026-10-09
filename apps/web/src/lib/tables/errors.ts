import { ApiError, toPresentedError } from '@ocopus/client-core';

/**
 * Copy for a failed tables / reservations / waitlist write (PRD 05 §7,
 * TBL-FR-39; edge cases 1 and 10). Every case refetches; only the sentence
 * differs. The server's own message wins for 4xx (00 §7.1).
 */
export function writeMessage(failure: unknown): string {
  if (failure instanceof ApiError) {
    switch (failure.code) {
      case 'TABLE_NOT_AVAILABLE':
        return 'That table was just taken. Pick another.';
      case 'RESERVATION_STATUS_CONFLICT':
      case 'WAITLIST_STATUS_CONFLICT':
        return 'Changed by someone else — updated.';
      case 'RESERVATION_INVALID_TRANSITION':
      case 'WAITLIST_INVALID_TRANSITION':
        return `${toPresentedError(failure).message} The list has been updated.`;
      default:
        break;
    }
    if (failure.status === 409 && !failure.code)
      return toPresentedError(failure).message || 'Changed by someone else — updated.';
  }
  return toPresentedError(failure).message;
}

/** A booking or table conflict (409) belongs on the Table field (TBL-FR-25). */
export const isTableConflict = (failure: unknown): boolean =>
  failure instanceof ApiError && (failure.status === 409 || failure.code === 'TABLE_NOT_AVAILABLE');
