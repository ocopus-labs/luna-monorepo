import type { BusinessContext } from '@ocopus/client-core';
import type { CapabilityReason } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/** What the caller may do in Delivery (CX6), from `$lib/access/delivery-access`, as plain flags. */
export interface DeliveryAccess {
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  readonly role: string;
  /** Feature grace: writes visible but disabled, with the billing link. */
  readonly graceReadOnly: boolean;
  /** Assign a pending delivery (MANAGER+). */
  readonly assign: boolean;
  /** Another driver for an assigned / picked-up delivery (MANAGER+). */
  readonly reassign: boolean;
  /** Picked up → On the way → Delivered, and Mark failed (STAFF+). */
  readonly advance: boolean;
  /** Share the rider link (STAFF+). */
  readonly riderLink: boolean;
  readonly drivers: { readonly read: boolean; readonly create: boolean; readonly edit: boolean };
  readonly zones: { readonly read: boolean; readonly create: boolean; readonly edit: boolean };
  readonly bands: { readonly read: boolean; readonly save: boolean };
  /** Delivery fees on the board (MANAGER+); STAFF see only the cash to collect. */
  readonly money: boolean;
  /** Settings › Online store › Delivery (MANAGER+). */
  readonly settings: boolean;
}

export interface DeliveryPage {
  readonly businessId: string;
  readonly businessName: string;
  readonly slug: string;
  /** `/{type}/{slug}` */
  readonly tenant: string;
  readonly currency: string;
  readonly timezone: string;
  /** The outlet's map pin (bands are measured from it); null = not set. */
  readonly outlet: { readonly lat: number; readonly lng: number } | null;
  readonly access: DeliveryAccess;
}

export function deliveryPage(data: {
  outcome: string;
  context?: BusinessContext;
  delivery?: DeliveryAccess | null;
}): DeliveryPage | null {
  if (data.outcome !== 'ok' || !data.context || !data.delivery) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    slug: b.slug,
    tenant: tenantBase(b.type, b.slug),
    currency: b.currency,
    timezone: b.timezone,
    outlet: b.outlet ?? null,
    access: data.delivery,
  };
}
