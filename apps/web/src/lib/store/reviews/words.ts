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
