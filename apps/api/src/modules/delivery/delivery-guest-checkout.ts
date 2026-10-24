import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  GuestDelivery,
  GuestDeliveryCharge,
  GuestDeliveryDb,
  GuestDeliveryZone,
  GuestPendingDelivery,
} from 'src/lib/packs/guest-delivery.port';
import { createPendingDelivery, initialEtaWindow } from './delivery-record';
import { resolveDeliveryCharge } from './delivery-zone-charge';
import { DeliveryZoneService } from './delivery-zone.service';

/**
 * The delivery pack's side of guest online checkout (BND-3b), registered under
 * `GUEST_DELIVERY_PROVIDER`: the storefront's zones, the server-side fee for a
 * pin, the order's pending delivery row and the first arrival window. Thin:
 * each is the function checkout called directly before.
 */
@Injectable()
export class DeliveryGuestCheckout implements GuestDelivery {
  constructor(private readonly zones: DeliveryZoneService) {}

  getZones(businessId: string): Promise<GuestDeliveryZone[]> {
    return this.zones.getZones(businessId);
  }

  resolveCharge(
    db: GuestDeliveryDb,
    businessId: string,
    location: { lat: number; lng: number } | null | undefined,
    subtotal: number | null,
    outletAddress?: unknown,
  ): Promise<GuestDeliveryCharge> {
    return resolveDeliveryCharge(
      db,
      businessId,
      location,
      subtotal,
      outletAddress,
    );
  }

  createPending(
    tx: Pick<Prisma.TransactionClient, 'delivery'>,
    input: GuestPendingDelivery,
  ): Promise<unknown> {
    return createPendingDelivery(tx, input);
  }

  etaWindow(
    now: Date,
    prepMinutes: number | null | undefined,
    travelMinutes: number | null | undefined,
  ): { from: Date; to: Date } | null {
    return initialEtaWindow(now, prepMinutes, travelMinutes);
  }
}
