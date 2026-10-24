import type { Type } from '@nestjs/common';
import { AggregatorModule } from './modules/aggregator';
import { AppointmentModule } from './modules/appointment';
import { CommissionModule } from './modules/commission';
import { DeliveryModule } from './modules/delivery';
import { FloorPlanModule } from './modules/floor-plan';
import { KitchenStationModule } from './modules/kitchen-station';
import { OnlineBookingModule } from './modules/online-booking';
import { QrModule } from './modules/qr';
import { ReservationModule } from './modules/reservation';
import { ResourceModule } from './modules/resource';
import { ServiceRequestModule } from './modules/service-request';
import { TableModule } from './modules/table';
import { WaitlistModule } from './modules/waitlist';

/**
 * Vertical packs the API can boot with (BND-3, foundations plan §6).
 *
 * Core (platform + commerce, see apps/api/.dependency-cruiser.cjs) is always
 * loaded. Each pack adds its own Nest modules on top. `AppModule` itself is
 * the production boot with every pack; `AppModule.forPacks(packs)` is the
 * same module with only the listed packs' modules imported.
 *
 * These lists must match the `pack-*` layers in .dependency-cruiser.cjs;
 * `app-packs.spec.ts` asserts that, and that every module listed here is one
 * `AppModule` imports.
 */
export const ALL_PACKS = ['restaurant', 'salon', 'retail'] as const;

export type PackName = (typeof ALL_PACKS)[number];

export const PACK_MODULES: Readonly<Record<PackName, readonly Type[]>> = {
  restaurant: [
    TableModule,
    FloorPlanModule,
    QrModule,
    ServiceRequestModule,
    ReservationModule,
    KitchenStationModule,
    DeliveryModule,
    WaitlistModule,
    AggregatorModule,
  ],
  salon: [
    OnlineBookingModule,
    AppointmentModule,
    CommissionModule,
    ResourceModule,
  ],
  // Retail has no pack-only modules yet: today it is core + commerce (CAT-*
  // variants, ORD-4 returns and TAX-2 MRP all live in commerce).
  retail: [],
};

/**
 * `imports` filtered down to core plus the given packs, keeping the original
 * order (controller registration and lifecycle-hook order follow it).
 */
export function importsForPacks<T>(
  imports: readonly T[],
  packs: readonly PackName[],
): T[] {
  const unknown = packs.filter((p) => !ALL_PACKS.includes(p));
  if (unknown.length) {
    throw new Error(
      `Unknown pack(s): ${unknown.join(', ')}. Known: ${ALL_PACKS.join(', ')}`,
    );
  }
  const dropped = new Set<unknown>(
    ALL_PACKS.filter((p) => !packs.includes(p)).flatMap((p) => PACK_MODULES[p]),
  );
  return imports.filter((m) => !dropped.has(m));
}
