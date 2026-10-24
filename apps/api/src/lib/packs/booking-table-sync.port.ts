import type { DiscoveryService } from '@nestjs/core';
import { findPackPort } from './pack-providers';

/**
 * BND-3b: after a guest cancels an online booking that held a table, the
 * table's status is recomputed (`ReservationService.syncTableStatus`). Tables
 * are the restaurant pack's, so the online booking module (salon pack) reaches
 * it through this port: the reservation module registers
 * `{ provide: BOOKING_TABLE_SYNC_PROVIDER, useExisting: ReservationService }`
 * and online booking injects `BOOKING_TABLE_SYNC` (`bookingTableSyncPort`).
 * Without the restaurant pack there are no tables to sync: a no-op.
 *
 * The bookings themselves stay `Reservation` rows written by
 * `OnlineBookingService` through Prisma; it never used `ReservationService`
 * for storage, so no storage service had to move.
 */
export const BOOKING_TABLE_SYNC_PROVIDER = Symbol(
  'BOOKING_TABLE_SYNC_PROVIDER',
);
export const BOOKING_TABLE_SYNC = Symbol('BOOKING_TABLE_SYNC');

export interface BookingTableSync {
  syncTableStatus(tableId: string, businessId: string): Promise<void>;
}

export function bookingTableSyncPort(
  discovery: Pick<DiscoveryService, 'getProviders'>,
): BookingTableSync {
  let impl: BookingTableSync | null = null;
  return {
    syncTableStatus(tableId, businessId) {
      impl ??= findPackPort<BookingTableSync>(
        discovery,
        BOOKING_TABLE_SYNC_PROVIDER,
      );
      return impl
        ? impl.syncTableStatus(tableId, businessId)
        : Promise.resolve();
    },
  };
}
