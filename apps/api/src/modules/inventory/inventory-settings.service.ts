import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  inventorySettingsOf,
  settingsVersionOf,
  type InventorySettings,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import type { ToleranceSettingDto, UpdateInventorySettingsDto } from './dto';
import { StockAvailabilityService } from './stock-availability.service';

/**
 * `Restaurant.settings.inventory` (inventory-brief §6.9, D24): the per-
 * business switches for each automation. Saved under the business row lock
 * with a section version (409 SETTINGS_CONFLICT), audited with the old and
 * new values of every field that changed.
 */
@Injectable()
export class InventorySettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async get(
    restaurantId: string,
  ): Promise<InventorySettings & { version: number }> {
    const row = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { settings: true },
    });
    return {
      ...inventorySettingsOf(row?.settings),
      version: settingsVersionOf(row?.settings, 'inventory'),
    };
  }

  async update(
    restaurantId: string,
    input: UpdateInventorySettingsDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<InventorySettings & { version: number }> {
    const { expectedVersion, availability, tolerances, ...rest } = input;
    const { next, version, changes } = await this.prisma.$transaction(
      async (tx) => {
        const settings = await readSettingsForUpdate(tx, restaurantId);
        assertSettingsVersion(settings, 'inventory', expectedVersion);
        const current = inventorySettingsOf(settings);
        const next: InventorySettings = inventorySettingsOf({
          inventory: {
            ...current,
            ...Object.fromEntries(
              Object.entries(rest).filter(([, v]) => v !== undefined),
            ),
            availability: {
              ...current.availability,
              ...Object.fromEntries(
                Object.entries(availability ?? {}).filter(
                  ([, v]) => v !== undefined,
                ),
              ),
            },
            // A group sent replaces it; null goes back to the default.
            tolerances: Object.fromEntries(
              Object.entries({
                ...current.tolerances,
                ...Object.fromEntries(
                  Object.entries(tolerances ?? {})
                    .filter(([, v]) => v !== undefined)
                    .map(([g, v]) => {
                      const t = v as ToleranceSettingDto | null;
                      return [g, t ? { pct: t.pct, absBase: t.absBase } : null];
                    }),
                ),
              }).filter(([, v]) => v !== null),
            ),
          },
        });
        const diff: Record<string, { from: unknown; to: unknown }> = {};
        for (const k of Object.keys(next) as (keyof InventorySettings)[]) {
          if (k === 'availability') {
            for (const c of ['pos', 'qr', 'online'] as const) {
              if (current.availability[c] !== next.availability[c]) {
                diff[`availability.${c}`] = {
                  from: current.availability[c],
                  to: next.availability[c],
                };
              }
            }
          } else if (k === 'tolerances') {
            const groups = new Set([
              ...Object.keys(current.tolerances),
              ...Object.keys(next.tolerances),
            ]) as Set<keyof InventorySettings['tolerances']>;
            for (const g of groups) {
              const a = current.tolerances[g] ?? null;
              const b = next.tolerances[g] ?? null;
              if (JSON.stringify(a) !== JSON.stringify(b)) {
                diff[`tolerances.${g}`] = { from: a, to: b };
              }
            }
          } else if (current[k] !== next[k]) {
            diff[k] = { from: current[k], to: next[k] };
          }
        }
        const saved = bumpSettingsVersions({ ...settings, inventory: next }, [
          'inventory',
        ]);
        await tx.restaurant.update({
          where: { id: restaurantId },
          data: { settings: saved as object },
        });
        await tx.auditLog.create({
          data: {
            restaurantId,
            userId,
            action: 'inventory.settings_updated',
            resource: 'inventory_settings',
            details: { changes: diff } as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });
        // The low threshold decides `low` vs `ok`: restate every dish.
        const changes =
          current.lowPortionThreshold !== next.lowPortionThreshold
            ? await this.availability.recompute(
                tx,
                restaurantId,
                { all: true },
                next.lowPortionThreshold,
              )
            : [];
        return {
          next,
          version: settingsVersionOf(saved, 'inventory'),
          changes,
        };
      },
    );
    emitCatalogStockState(this.eventEmitter, restaurantId, changes);
    // After commit: other devices reload (BE-READ-03).
    emitSettingsChanged(
      this.eventEmitter,
      restaurantId,
      { versions: { inventory: version } },
      ['inventory'],
    );
    return { ...next, version };
  }
}
