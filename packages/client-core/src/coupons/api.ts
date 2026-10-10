import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * Coupons (customers-brief §5.5, §9). Uses, counts and statuses are server
 * figures; windows are business-timezone dates.
 */

export type CouponView = Schema<'CouponViewDto'>;
export type CouponList = Schema<'CouponListResponseDto'>;
export type CouponDetail = Schema<'CouponDetailResponseDto'>;
export type CouponRedemptionRow = Schema<'CouponRedemptionRowDto'>;
export type ApplicableCoupon = Schema<'ApplicableCouponDto'>;
export type CouponInput = Schema<'CreateCouponDto'>;
/**
 * A patch. The API clears a nullable rule on `null` (no cap, no limit, no
 * end date), which the generated DTO type doesn't say, so it is widened here.
 */
export type CouponPatch = Omit<
  Schema<'UpdateCouponDto'>,
  'maxDiscount' | 'totalRedemptionLimit' | 'perCustomerLimit' | 'validUntil' | 'validFrom'
> & {
  maxDiscount?: number | null;
  totalRedemptionLimit?: number | null;
  perCustomerLimit?: number | null;
  validFrom?: string | null;
  validUntil?: string | null;
};
export type CouponStatusFilter = 'active' | 'scheduled' | 'expired' | 'inactive' | 'archived';

export const couponKeys = {
  all: (businessId: string) => ['biz', businessId, 'coupons'] as const,
  list: (businessId: string, status?: CouponStatusFilter) =>
    ['biz', businessId, 'coupons', 'list', status ?? 'all'] as const,
  detail: (businessId: string, id: string) => ['biz', businessId, 'coupons', 'detail', id] as const,
  applicable: (businessId: string) => ['biz', businessId, 'coupons', 'applicable'] as const,
} as const;

/** A coupon write → everything under `coupons` (customers-brief §12.1). */
export async function invalidateCoupons(
  queryClient: QueryClient,
  businessId: string,
): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: couponKeys.all(businessId) });
}

const biz = (businessId: string) => ({ params: { path: { businessId } } });

/** Every coupon, or one status's; `counts` always covers them all. */
export async function fetchCoupons(
  client: PolicyClient,
  businessId: string,
  status?: CouponStatusFilter,
): Promise<CouponList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/coupons', {
      params: { path: { businessId }, query: status ? { status } : {} },
    }),
  );
}

export async function fetchCoupon(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<CouponDetail> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/coupons/{id}', {
      params: { path: { businessId, id } },
    }),
  );
}

export async function fetchApplicableCoupons(
  client: PolicyClient,
  businessId: string,
): Promise<ApplicableCoupon[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/coupons/applicable', biz(businessId)),
  );
  return r.coupons;
}

export async function createCoupon(
  client: PolicyClient,
  businessId: string,
  body: CouponInput,
): Promise<CouponView> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/coupons', { ...biz(businessId), body }),
  );
}

export async function updateCoupon(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: CouponPatch,
): Promise<CouponView> {
  return unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/coupons/{id}', {
      params: { path: { businessId, id } },
      body: body as Schema<'UpdateCouponDto'>,
    }),
  );
}

export async function archiveCoupon(
  client: PolicyClient,
  businessId: string,
  id: string,
  archived: boolean,
): Promise<CouponView> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/coupons/{id}/archive', {
      params: { path: { businessId, id } },
      body: { archived },
    }),
  );
}

/** Only an unused coupon; one with uses is a 409 COUPON_IN_USE (archive it). */
export async function deleteCoupon(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/coupons/{id}', {
      params: { path: { businessId, id } },
    }),
  );
}

/** A random, readable code (no 0/O/1/I), for "Generate". */
export function generateCouponCode(length = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}
