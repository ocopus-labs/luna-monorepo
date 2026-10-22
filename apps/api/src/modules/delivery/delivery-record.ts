import * as crypto from 'crypto';
import type { Prisma } from '@prisma/client';
import { etaWindow } from '@ocopus/domain';
import { sealText } from 'src/lib/crypto';

/**
 * The delivery row a delivery order gets at creation (BE-DLV-01): one per
 * order (BE-14, unique `orderId`), `pending` until a driver is assigned, and
 * carrying the customer name, phone, address and the fee actually charged
 * from the start (CUS-16) so the board and the public tracker never show an
 * empty name or a fee of 0 for a charged order.
 *
 * A plain function taking the transaction client, so the order paths (POS,
 * online) write it inside their own order-creation transaction: an order that
 * rolls back leaves no delivery behind, and a committed delivery order always
 * has one.
 */

export interface PendingDeliveryInput {
  restaurantId: string;
  orderId: string;
  customerName?: string | null;
  customerPhone?: string | null;
  customerAddress: string;
  deliveryFee: number;
  /** CX5 (plan §4.13): GST on the fee, as on the order's pricing. */
  feeTax?: number | null;
  zoneId?: string | null;
  /** CX5: the distance band that priced it. */
  bandId?: string | null;
  estimatedMinutes?: number | null;
  notes?: string | null;
  /** The customer's map pin (BE-24). */
  location?: { lat: number; lng: number } | null;
  /** Minutes until the order should be ready (for the arrival window). */
  prepMinutes?: number | null;
  /** The clock (tests). */
  now?: Date;
}

/**
 * The first arrival window (plan §4.11): now + preparation + minutes on the
 * road, as a 15-minute window. Null without road minutes.
 */
export function initialEtaWindow(
  now: Date,
  prepMinutes: number | null | undefined,
  travelMinutes: number | null | undefined,
): { from: Date; to: Date } | null {
  if (!travelMinutes || !(travelMinutes > 0)) return null;
  const prep = prepMinutes && prepMinutes > 0 ? prepMinutes : 0;
  const w = etaWindow(
    new Date(now.getTime() + (prep + travelMinutes) * 60_000),
    undefined,
    now,
  );
  return w ? { from: new Date(w.from), to: new Date(w.to) } : null;
}

export function newDeliveryTrackingToken(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function createPendingDelivery(
  tx: Pick<Prisma.TransactionClient, 'delivery'>,
  input: PendingDeliveryInput,
) {
  const eta = initialEtaWindow(
    input.now ?? new Date(),
    input.prepMinutes,
    input.estimatedMinutes,
  );
  return tx.delivery.create({
    data: {
      restaurantId: input.restaurantId,
      orderId: input.orderId,
      status: 'pending',
      customerName: input.customerName?.trim() || null,
      // Guest contact is sealed at rest (compliance PR-2); readers openText.
      customerPhone:
        sealText(input.customerPhone?.trim() || '', { untrusted: true }) ?? '',
      customerAddress:
        sealText(input.customerAddress, { untrusted: true }) ?? '',
      deliveryFee: input.deliveryFee,
      feeTax: input.feeTax ?? 0,
      zoneId: input.zoneId ?? null,
      bandId: input.bandId ?? null,
      etaFrom: eta?.from ?? null,
      etaTo: eta?.to ?? null,
      estimatedMinutes: input.estimatedMinutes ?? null,
      notes: input.notes?.trim() || null,
      latitude: input.location?.lat ?? null,
      longitude: input.location?.lng ?? null,
      trackingToken: newDeliveryTrackingToken(),
    },
  });
}

/**
 * One display line for a structured address (POS `customerInfo.address`), or
 * the string as given (online checkout).
 */
export function formatDeliveryAddress(
  address:
    | string
    | {
        street?: string;
        city?: string;
        state?: string;
        postalCode?: string;
      }
    | null
    | undefined,
): string {
  if (!address) return '';
  if (typeof address === 'string') return address.trim();
  const cityLine = [address.city, address.state].filter(Boolean).join(', ');
  return [address.street, cityLine, address.postalCode]
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(', ');
}
