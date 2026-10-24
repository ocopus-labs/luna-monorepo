import { BadRequestException } from '@nestjs/common';
import type { DiscoveryService } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import type { OrderDeliveryCharge } from 'src/lib/orders/order-lifecycle';
import type { PrismaService } from 'src/modules/prisma';
import { findPackPort } from './pack-providers';

/**
 * BND-3b: what guest online checkout (commerce `CustomerOrderModule`) needs
 * from delivery, as a port. The delivery pack registers its implementation
 * under `GUEST_DELIVERY_PROVIDER` (`{ provide: GUEST_DELIVERY_PROVIDER,
 * useExisting: DeliveryGuestCheckout }`); checkout injects `GUEST_DELIVERY`
 * (`guestDeliveryPort`) and never imports the pack. Without the pack the
 * storefront lists no zones and a delivery order or quote is refused
 * (`ORDER_TYPE_NOT_ACCEPTED`), as the till refuses one (ORD-2).
 */
export const GUEST_DELIVERY_PROVIDER = Symbol('GUEST_DELIVERY_PROVIDER');
export const GUEST_DELIVERY = Symbol('GUEST_DELIVERY');

/** The fee and area for a pin (zone/band; see `resolveDeliveryCharge`). */
export type GuestDeliveryCharge = Omit<OrderDeliveryCharge, 'override'>;

/** A delivery zone as the storefront lists it. */
export interface GuestDeliveryZone {
  id: string;
  name: string;
  deliveryFee: unknown;
  minOrderAmount: unknown;
  estimatedMinutes: number | null;
}

/** The online order's pending delivery row (BE-DLV-01). */
export interface GuestPendingDelivery {
  businessId: string;
  orderId: string;
  customerName?: string | null;
  customerPhone?: string | null;
  customerAddress: string;
  deliveryFee: number;
  feeTax?: number | null;
  notes?: string | null;
  zoneId?: string | null;
  bandId?: string | null;
  estimatedMinutes?: number | null;
  location?: { lat: number; lng: number } | null;
  prepMinutes?: number | null;
}

export type GuestDeliveryDb = Pick<
  PrismaService,
  'deliveryZone' | 'deliveryBand'
>;

export interface GuestDelivery {
  /** The business's active delivery zones. */
  getZones(businessId: string): Promise<GuestDeliveryZone[]>;
  /**
   * The fee for a pin, server-side (BE-24, CX5); coded 400s
   * (`DELIVERY_OUT_OF_ZONE`, …) when it can't be delivered. `subtotal` null
   * skips the minimum check.
   */
  resolveCharge(
    db: GuestDeliveryDb,
    businessId: string,
    location: { lat: number; lng: number } | null | undefined,
    subtotal: number | null,
    outletAddress?: unknown,
  ): Promise<GuestDeliveryCharge>;
  /** Write the order's pending delivery row inside the order transaction. */
  createPending(
    tx: Pick<Prisma.TransactionClient, 'delivery'>,
    input: GuestPendingDelivery,
  ): Promise<unknown>;
  /** The first arrival window: now + preparation + minutes on the road. */
  etaWindow(
    now: Date,
    prepMinutes: number | null | undefined,
    travelMinutes: number | null | undefined,
  ): { from: Date; to: Date } | null;
}

/**
 * The refusal without the pack: the same coded blocker as a business that
 * doesn't accept delivery (`orderTypeBlocker`), so the storefront already
 * knows how to say it.
 */
const unavailable = () =>
  new BadRequestException({
    code: 'ORDER_TYPE_NOT_ACCEPTED',
    message: 'Delivery orders are not accepted by this business',
    details: { orderType: 'delivery' },
  });

/** Checkout without the delivery pack: no zones, no delivery. */
const NO_DELIVERY: GuestDelivery = {
  getZones: () => Promise.resolve([]),
  resolveCharge: () => Promise.reject(unavailable()),
  createPending: () => Promise.reject(unavailable()),
  etaWindow: () => null,
};

/**
 * The consumer side: looks the pack's implementation up on first use and
 * keeps it once found (an app singleton). `NO_DELIVERY` while none is
 * provided (the pack isn't in this app).
 */
export function guestDeliveryPort(
  discovery: Pick<DiscoveryService, 'getProviders'>,
): GuestDelivery {
  let impl: GuestDelivery | null = null;
  const current = (): GuestDelivery => {
    impl ??= findPackPort<GuestDelivery>(discovery, GUEST_DELIVERY_PROVIDER);
    return impl ?? NO_DELIVERY;
  };
  return {
    getZones: (businessId) => current().getZones(businessId),
    resolveCharge: (db, businessId, location, subtotal, outletAddress) =>
      current().resolveCharge(
        db,
        businessId,
        location,
        subtotal,
        outletAddress,
      ),
    createPending: (tx, input) => current().createPending(tx, input),
    etaWindow: (now, prep, travel) => current().etaWindow(now, prep, travel),
  };
}
