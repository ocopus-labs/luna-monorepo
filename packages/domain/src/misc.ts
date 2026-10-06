/** Smaller vocabularies: coupons, bookable resources, tax regimes, consent. */

/** `Coupon.discountType`. Orders use `ORDER_DISCOUNT_TYPES` instead. */
export const COUPON_DISCOUNT_TYPES = ['flat', 'percent', 'free_delivery'] as const;
export type CouponDiscountType = (typeof COUPON_DISCOUNT_TYPES)[number];

/** Bookable resources (appointments): chairs, rooms, equipment. */
export const RESOURCE_TYPES = ['chair', 'room', 'equipment', 'other'] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const RESOURCE_STATUSES = ['active', 'inactive'] as const;
export type ResourceStatus = (typeof RESOURCE_STATUSES)[number];

/**
 * Tax regime ids (`TaxSettings.regime`). The API stores the string unvalidated
 * today (BE-40); the calculator treats an unknown non-GST regime as `vat_eu`.
 */
export const TAX_REGIMES = [
  'gst_india',
  'vat_eu',
  'vat_uk',
  'sales_tax_us',
  'custom',
] as const;
export type TaxRegime = (typeof TAX_REGIMES)[number];

/** The consent categories the platform tracks (GDPR Art. 7 / ePrivacy). */
export const CONSENT_TYPES = [
  'essential',
  'analytics',
  'marketing',
  'data_processing',
] as const;
export type ConsentType = (typeof CONSENT_TYPES)[number];

/** Commission rate types (`CommissionRule.rateType`). */
export const COMMISSION_RATE_TYPES = ['percentage', 'flat'] as const;

/** Receipt delivery channels. */
export const RECEIPT_CHANNELS = ['email', 'whatsapp'] as const;
