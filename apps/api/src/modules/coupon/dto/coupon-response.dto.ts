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

export class CouponDetailResponseDto {
  coupon: CouponViewDto;
  redemptions: CouponRedemptionRowDto[];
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
