import { unwrap } from '@ocopus/contract';
import type { LatLng } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import {
  parseDeliveryBands,
  parseDeliveryBoard,
  parseDeliveryBoardItem,
  parseDeliveryDriver,
  parseDeliveryDrivers,
  parseDeliveryPointQuote,
  parseDeliveryZone,
  parseDeliveryZones,
  parseRiderLink,
  type DeliveryBand,
  type DeliveryBoard,
  type DeliveryBoardItem,
  type DeliveryDriver,
  type DeliveryPointQuote,
  type DeliveryZone,
  type RiderLink,
} from './model';

/**
 * The staff delivery calls (delivery-brief §2–§5; prefix
 * `/business/:businessId/delivery`, feature `delivery`). Reads are uncached;
 * every write is followed by an uncached refetch of what it changed (no
 * optimistic board: one server truth, brief §3.2).
 */

export const deliveryKeys = {
  all: (businessId: string) => ['biz', businessId, 'delivery'] as const,
  board: (businessId: string) => ['biz', businessId, 'delivery', 'board'] as const,
  drivers: (businessId: string) => ['biz', businessId, 'delivery', 'drivers'] as const,
  availableDrivers: (businessId: string) =>
    ['biz', businessId, 'delivery', 'drivers', 'available'] as const,
  zones: (businessId: string) => ['biz', businessId, 'delivery', 'zones'] as const,
  bands: (businessId: string) => ['biz', businessId, 'delivery', 'bands'] as const,
};

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const byId = (businessId: string, id: string) => ({ params: { path: { businessId, id } } });
const itemOf = (raw: unknown): DeliveryBoardItem | null =>
  parseDeliveryBoardItem(
    raw && typeof raw === 'object' && 'delivery' in raw ? (raw as { delivery: unknown }).delivery : raw,
  );

// ── Board ──────────────────────────────────────────────────────────────

export async function fetchDeliveryBoard(client: PolicyClient, businessId: string): Promise<DeliveryBoard> {
  return parseDeliveryBoard(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/delivery/active', biz(businessId))),
  );
}

/** MANAGER+: give a pending delivery to an available driver (single winner). */
export async function assignDelivery(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  driverId: string,
  /** QA-5: a manager's explicit choice to send an unpaid online order as cash on delivery. */
  opts: { convertToCod?: boolean } = {},
): Promise<DeliveryBoardItem | null> {
  return itemOf(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/delivery/assign', {
        ...biz(businessId),
        body: { orderId, driverId, ...(opts.convertToCod && { convertToCod: true }) },
      }),
    ),
  );
}

/** QA-5, MANAGER+: send a failed delivery again with a driver. */
export async function retryDelivery(
  client: PolicyClient,
  businessId: string,
  deliveryId: string,
  driverId: string,
): Promise<DeliveryBoardItem | null> {
  return itemOf(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/delivery/{id}/retry', {
        ...byId(businessId, deliveryId),
        body: { driverId },
      }),
    ),
  );
}

/** QA-5, MANAGER+: the guest collects a failed delivery from the restaurant. */
export async function switchDeliveryToPickup(
  client: PolicyClient,
  businessId: string,
  deliveryId: string,
): Promise<DeliveryBoardItem | null> {
  return itemOf(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/delivery/{id}/pickup', byId(businessId, deliveryId)),
    ),
  );
}

/** MANAGER+: another driver for an assigned or picked-up delivery (BE-DLV-03). */
export async function reassignDelivery(
  client: PolicyClient,
  businessId: string,
  deliveryId: string,
  driverId: string,
  reason?: string,
): Promise<DeliveryBoardItem | null> {
  const r = reason?.trim();
  return itemOf(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/delivery/{id}/reassign', {
        ...byId(businessId, deliveryId),
        body: { driverId, ...(r ? { reason: r } : {}) },
      }),
    ),
  );
}

/** STAFF+: move a delivery one step (conditional on the status read, BE-DLV-10). */
export async function setDeliveryStatus(
  client: PolicyClient,
  businessId: string,
  deliveryId: string,
  status: 'picked_up' | 'in_transit' | 'delivered' | 'failed',
  reason?: string,
): Promise<DeliveryBoardItem | null> {
  const r = reason?.trim();
  return itemOf(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/delivery/{id}/status', {
        ...byId(businessId, deliveryId),
        body: { status, ...(r ? { reason: r } : {}) },
      }),
    ),
  );
}

/** STAFF+: a fresh rider link (`/r/<token>`); each call rotates the token. */
export async function issueRiderLink(
  client: PolicyClient,
  businessId: string,
  deliveryId: string,
): Promise<RiderLink> {
  return parseRiderLink(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/delivery/{id}/rider-link', byId(businessId, deliveryId)),
    ),
  );
}

// ── Drivers ────────────────────────────────────────────────────────────

export async function fetchDeliveryDrivers(
  client: PolicyClient,
  businessId: string,
  status?: 'available' | 'busy' | 'offline',
): Promise<DeliveryDriver[]> {
  return parseDeliveryDrivers(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/delivery/drivers', {
        params: { path: { businessId }, query: status ? { status } : {} },
      }),
    ),
  );
}

export interface DriverInput {
  readonly name: string;
  /** As typed; the server normalises it to E.164 (default region IN). */
  readonly phone: string;
  readonly vehicleType: string | null;
}

const driverOf = (raw: unknown): DeliveryDriver | null =>
  parseDeliveryDriver(
    raw && typeof raw === 'object' && 'driver' in raw ? (raw as { driver: unknown }).driver : raw,
  );

export async function createDeliveryDriver(
  client: PolicyClient,
  businessId: string,
  input: DriverInput,
): Promise<DeliveryDriver | null> {
  return driverOf(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/delivery/drivers', {
        ...biz(businessId),
        body: {
          name: input.name.trim(),
          phone: input.phone.trim(),
          ...(input.vehicleType ? { vehicleType: input.vehicleType } : {}),
        },
      }),
    ),
  );
}

export async function updateDeliveryDriver(
  client: PolicyClient,
  businessId: string,
  driverId: string,
  patch: Partial<DriverInput> & { readonly isActive?: boolean },
): Promise<DeliveryDriver | null> {
  return driverOf(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/delivery/drivers/{id}', {
        ...byId(businessId, driverId),
        body: {
          ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
          ...(patch.phone !== undefined ? { phone: patch.phone.trim() } : {}),
          ...(patch.vehicleType ? { vehicleType: patch.vehicleType } : {}),
          ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        },
      }),
    ),
  );
}

// ── Zones ──────────────────────────────────────────────────────────────

export interface ZoneInput {
  readonly name: string;
  readonly polygon: readonly LatLng[];
  /** Decimal strings (BE-DLV-06). */
  readonly deliveryFee: string;
  readonly minOrderAmount: string;
  readonly estimatedMinutes: number;
}

const zoneBody = (input: ZoneInput) => ({
  name: input.name.trim(),
  // The generated contract types the outline as `string[]` (Swagger can't
  // read a tuple array); the API validates `[lat, lng][]` (BE-DLV-04).
  polygon: input.polygon.map(([lat, lng]) => [lat, lng]) as unknown as string[],
  deliveryFee: input.deliveryFee.trim() || '0',
  minOrderAmount: input.minOrderAmount.trim() || '0',
  estimatedMinutes: input.estimatedMinutes,
});

const zoneOf = (raw: unknown): DeliveryZone | null =>
  parseDeliveryZone(raw && typeof raw === 'object' && 'zone' in raw ? (raw as { zone: unknown }).zone : raw);

export async function fetchDeliveryZones(client: PolicyClient, businessId: string): Promise<DeliveryZone[]> {
  return parseDeliveryZones(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/delivery/zones', biz(businessId))),
  );
}

export async function createDeliveryZone(
  client: PolicyClient,
  businessId: string,
  input: ZoneInput,
): Promise<DeliveryZone | null> {
  return zoneOf(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/delivery/zones', {
        ...biz(businessId),
        body: zoneBody(input),
      }),
    ),
  );
}

export async function updateDeliveryZone(
  client: PolicyClient,
  businessId: string,
  zoneId: string,
  input: ZoneInput,
): Promise<DeliveryZone | null> {
  return zoneOf(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/delivery/zones/{id}', {
        ...byId(businessId, zoneId),
        body: zoneBody(input),
      }),
    ),
  );
}

/** "Test a point": the server's fee for a pin (zones first, then bands). */
export async function testDeliveryPoint(
  client: PolicyClient,
  businessId: string,
  at: { lat: number; lng: number },
): Promise<DeliveryPointQuote> {
  return parseDeliveryPointQuote(
    await unwrap(
      client.api.GET('/api/v1/delivery/fee', {
        params: { query: { businessId, lat: at.lat, lng: at.lng } },
      }),
    ),
  );
}

// ── Distance bands ─────────────────────────────────────────────────────

export interface BandInput {
  readonly id?: string;
  readonly maxKm: number;
  readonly fee: string;
  readonly minOrder: string;
  readonly extraMinutes: number;
}

export async function fetchDeliveryBands(client: PolicyClient, businessId: string): Promise<DeliveryBand[]> {
  return parseDeliveryBands(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/delivery/bands', biz(businessId))),
  );
}

/** MANAGER+: the whole list, nearest first (≤ 6); bands left out are retired. */
export async function saveDeliveryBands(
  client: PolicyClient,
  businessId: string,
  bands: readonly BandInput[],
): Promise<DeliveryBand[]> {
  return parseDeliveryBands(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/delivery/bands', {
        ...biz(businessId),
        body: {
          bands: bands.map((b) => ({
            ...(b.id ? { id: b.id } : {}),
            maxKm: b.maxKm,
            fee: b.fee.trim() || '0',
            minOrder: b.minOrder.trim() || '0',
            extraMinutes: b.extraMinutes,
          })),
        },
      }),
    ),
  );
}
