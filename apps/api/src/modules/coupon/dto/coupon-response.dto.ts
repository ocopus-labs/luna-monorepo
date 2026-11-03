/** Coupon response shapes, for the OpenAPI document (customers-brief §5.5). */

export class CouponViewDto {
  id: string;
  code: string;
  description: string | null;
  /** flat | percent | free_delivery */
  discountType: string;
  discountValue: number;
  maxDiscount: number | null;
  minOrderValue: number;
  firstOrderOnly: boolean;
  totalRedemptionLimit: number | null;
  perCustomerLimit: number | null;
  /** Live uses (released ones don't count). */
  redemptionCount: number;
  validFrom: Date | null;
  validUntil: Date | null;
  active: boolean;
  archivedAt: Date | null;
  /** pos | qr | online */
  channels: string[];
  /** Per-customer or first-order rules need a known customer (D10). */
  requiresCustomer: boolean;
  /** active | scheduled | expired | inactive | archived (server, business timezone). */
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export class CouponStatusCountsDto {
  all: number;
  active: number;
  scheduled: number;
  expired: number;
  inactive: number;
  archived: number;
}

export class CouponListResponseDto {
  coupons: CouponViewDto[];
  counts: CouponStatusCountsDto;
}

export class CouponRedemptionRowDto {
  id: string;
  createdAt: Date;
  orderId: string | null;
  orderNumber: string | null;
  customerId: string | null;
  /** Name only, or null for a guest or an erased customer. */
  customerName: string | null;
  discountAmount: number;
  releasedAt: Date | null;
  /** order_cancelled | order_refunded | removed */
  releaseReason: string | null;
}

/** One week of a coupon's use (UI-4e chart): counts and the discount given. */
export class CouponUsageWeekDto {
  /** Monday of the week, `YYYY-MM-DD` in the business time zone. */
  weekStart: string;
  /** Uses that still stand. */
  uses: number;
  /** Uses given back (order cancelled, refunded in full, coupon removed). */
  released: number;
  /** Discount given on the uses that stand, a decimal string. */
  discount: string;
}

/** The coupon's last 26 weeks, oldest first, zero weeks included. */
export class CouponUsageDto {
  timeZone: string;
  currency: string;
  weeks: CouponUsageWeekDto[];
  /** Discount given over the 26 weeks on the uses that stand, a decimal string. */
  discount: string;
}

export class CouponDetailResponseDto {
  coupon: CouponViewDto;
  redemptions: CouponRedemptionRowDto[];
  usage: CouponUsageDto;
}

export class ApplicableCouponDto {
  id: string;
  code: string;
  description: string | null;
  discountType: string;
  discountValue: number;
  maxDiscount: number | null;
  minOrderValue: number;
  requiresCustomer: boolean;
}

export class ApplicableCouponsResponseDto {
  coupons: ApplicableCouponDto[];
}

export class CouponDeletedResponseDto {
  deleted: boolean;
}
