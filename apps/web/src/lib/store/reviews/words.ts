import type { DeliveryFeedbackReason } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/** The quick reasons on a thumbs-down delivery, in the guest's language (CX9). */
export function deliveryReasonLabel(r: DeliveryFeedbackReason): string {
  switch (r) {
    case 'late':
      return m.store_review_reason_late();
    case 'cold':
      return m.store_review_reason_cold();
    case 'spilled':
      return m.store_review_reason_spilled();
    case 'rude':
      return m.store_review_reason_rude();
    case 'couldnt_find':
      return m.store_review_reason_couldnt_find();
  }
}

/** A public review's name: only what the guest typed, else "Verified guest". */
export function reviewerLabel(displayName: string | null | undefined): string {
  const t = displayName?.trim();
  return t ? t : m.store_reviews_verified_guest();
}

/** "Asked once" per order on this device: the sheet opens by itself only the first time. */
const ASKED_KEY = 'ocopus:review-asked';

export function reviewAsked(token: string): boolean {
  try {
    const raw = localStorage.getItem(ASKED_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) && list.includes(token);
  } catch {
    return true;
  }
}

export function markReviewAsked(token: string): void {
  try {
    const raw = localStorage.getItem(ASKED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
    if (list.includes(token)) return;
    // The last 50 orders are plenty; old tokens fall off.
    localStorage.setItem(ASKED_KEY, JSON.stringify([...list, token].slice(-50)));
  } catch {
    /* private mode: the sheet simply may ask again */
  }
}
