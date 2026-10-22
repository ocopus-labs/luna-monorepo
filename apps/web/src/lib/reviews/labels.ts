import type { DeliveryFeedbackReason, ReviewHideReason } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * Words for the review vocabularies (`@ocopus/domain` reviews.ts) on the
 * staff Reviews page. Message functions, called at render.
 */
const HIDE_REASON: Record<ReviewHideReason, () => string> = {
  spam: m.reviews_reason_spam,
  abusive: m.reviews_reason_abusive,
  personal_data: m.reviews_reason_personal_data,
  off_topic: m.reviews_reason_off_topic,
  conflict_of_interest: m.reviews_reason_conflict_of_interest,
  illegal: m.reviews_reason_illegal,
};

const DELIVERY_REASON: Record<DeliveryFeedbackReason, () => string> = {
  late: m.reviews_delivery_reason_late,
  cold: m.reviews_delivery_reason_cold,
  spilled: m.reviews_delivery_reason_spilled,
  rude: m.reviews_delivery_reason_rude,
  couldnt_find: m.reviews_delivery_reason_couldnt_find,
};

export function hideReasonLabel(reason: ReviewHideReason): string {
  return HIDE_REASON[reason]?.() ?? reason;
}

export function deliveryReasonLabel(reason: DeliveryFeedbackReason): string {
  return DELIVERY_REASON[reason]?.() ?? reason;
}
