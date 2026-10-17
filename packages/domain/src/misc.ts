/** Smaller vocabularies: coupons, bookable resources, tax regimes, consent. */

/** `Coupon.discountType`. Orders use `ORDER_DISCOUNT_TYPES` instead. */
export const COUPON_DISCOUNT_TYPES = ['flat', 'percent', 'free_delivery'] as const;
export type CouponDiscountType = (typeof COUPON_DISCOUNT_TYPES)[number];

/** Where a coupon code is accepted (`coupons.channels`). */
export const COUPON_CHANNELS = ['pos', 'qr', 'online'] as const;
export type CouponChannel = (typeof COUPON_CHANNELS)[number];

/** Why a coupon use was given back (`coupon_redemptions.release_reason`). */
export const COUPON_RELEASE_REASONS = ['order_cancelled', 'order_refunded', 'removed'] as const;
export type CouponReleaseReason = (typeof COUPON_RELEASE_REASONS)[number];

/** Coupon list status, computed server-side in the business timezone. */
export const COUPON_STATUSES = ['active', 'scheduled', 'expired', 'inactive', 'archived'] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];

/** Bookable resources (appointments): chairs, rooms, equipment. */
export const RESOURCE_TYPES = ['chair', 'room', 'equipment', 'other'] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const RESOURCE_STATUSES = ['active', 'inactive'] as const;
export type ResourceStatus = (typeof RESOURCE_STATUSES)[number];

/**
 * Tax regime ids (`TaxSettings.regime`). The API refuses any other id on write
 * (BE-40); a regime stored before that still reads back as it was.
 */
export const TAX_REGIMES = [
  'gst_india',
  'vat_eu',
  'vat_uk',
  'sales_tax_us',
  'custom',
] as const;
export type TaxRegime = (typeof TAX_REGIMES)[number];

/**
 * The consent-record types the platform tracks. `notice_ack` is the staff
 * privacy-notice acknowledgement (compliance PR-5, recorded with the notice
 * version); `marketing` and `analytics` are the optional, withdrawable
 * consents. `essential` and `data_processing` are kept for older records:
 * account processing now rests on the contract, not on consent.
 */
export const CONSENT_TYPES = [
  'essential',
  'analytics',
  'marketing',
  'data_processing',
  'notice_ack',
] as const;
export type ConsentType = (typeof CONSENT_TYPES)[number];

/** Commission rate types (`CommissionRule.rateType`). */
export const COMMISSION_RATE_TYPES = ['percentage', 'flat'] as const;

/** Receipt delivery channels. */
export const RECEIPT_CHANNELS = ['email', 'whatsapp'] as const;
