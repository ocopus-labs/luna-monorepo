import type { CapabilityReason } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/**
 * What the caller may do in Coupons (customers-brief §3, §5.5), as plain
 * flags from `$lib/server/coupons-access` (the capability map stays on the
 * server). Coupons are MANAGER+ behind the `coupons` feature; STAFF only
 * apply codes at the till.
 */
export interface CouponsAccess {
  /** The `coupons` feature is on and the caller may manage coupons. */
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  /** The business is in its grace period: reads stay, writes are disabled. */
  readonly graceReadOnly: boolean;
  readonly create: boolean;
  readonly edit: boolean;
  readonly archive: boolean;
  readonly remove: boolean;
  /** May switch the feature on (owners, Settings → Features). */
  readonly canEnableFeature: boolean;
  /** The business takes delivery orders, so "Free delivery" is offered. */
  readonly delivery: boolean;
  /** Loyalty is on, so points can be redeemed on top of a coupon (D6). */
  readonly loyalty: boolean;
  /** May open the customer profile from a redemption row. */
  readonly customers: boolean;
  /** May open the order from a redemption row. */
  readonly orders: boolean;
}

export interface CouponsPage {
  readonly businessId: string;
  readonly businessName: string;
  readonly tenant: string;
  readonly timezone: string;
  readonly currency: string;
}

export function couponsPage(data: {
  outcome: string;
  context?: {
    business: {
      id: string;
      name: string;
      type: string;
      slug: string;
      timezone: string;
      currency: string;
    };
  };
}): CouponsPage | null {
  if (data.outcome !== 'ok' || !data.context) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    tenant: tenantBase(b.type, b.slug),
    timezone: b.timezone,
    currency: b.currency,
  };
}
