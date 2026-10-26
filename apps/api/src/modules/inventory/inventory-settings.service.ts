import { ForbiddenException, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  inventorySettingsOf,
  isOwnerRole,
  settingsVersionOf,
  type InventorySettings,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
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
 * Settings only an owner may change (RX-03 approval, RX-04 receipt cost,
 * RX-05 bill match tolerances: wider bands post bills no one looked at,
 * RX-12 count approval).
 */
const OWNER_ONLY = [
  'poApprovalThreshold',
  'receiptCostTolerancePct',
  'billQtyTolerancePct',
  'billPriceTolerancePct',
  'countApprovalThreshold',
  // RX-11: the value transfer invoices are raised at (a tax position).
  'transferInvoiceValuation',
] as const;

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
    businessId: string,
  ): Promise<InventorySettings & { version: number }> {
    const row = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });
    return {
      ...inventorySettingsOf(row?.settings),
      version: settingsVersionOf(row?.settings, 'inventory'),
    };
  }

  async update(
    businessId: string,
    input: UpdateInventorySettingsDto,
    userId: string,
    context?: {
      ipAddress?: string;
      userAgent?: string;
      /**
       * The caller's business role. Given (null = an agent) → the purchasing
       * money controls (approval threshold, receipt-cost tolerance) are
       * owner-only; absent = a system caller.
       */
      role?: string | null;
    },
  ): Promise<InventorySettings & { version: number }> {
    const { expectedVersion, availability, tolerances, ...rest } = input;
    const { next, version, changes } = await this.prisma.$transaction(
      async (tx) => {
        const settings = await readSettingsForUpdate(tx, businessId);
        assertSettingsVersion(settings, 'inventory', expectedVersion);
        const current = inventorySettingsOf(settings);
        // RX-04: the approval threshold and the receipt-cost tolerance cap
        // what managers may spend, so only an owner changes them (a form
        // that sends them unchanged is fine).
        if (context && 'role' in context) {
          const changed = OWNER_ONLY.filter(
            (k) => rest[k] !== undefined && Number(rest[k]) !== current[k],
          );
          if (changed.length && !(context.role && isOwnerRole(context.role))) {
            throw new ForbiddenException({
              code: 'ROLE_REQUIRED',
              message:
                'Only an owner can change the approval threshold or the receipt price tolerance.',
              details: { fields: changed },
            });
          }
        }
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
        await tx.business.update({
          where: { id: businessId },
          data: { settings: saved as object },
        });
        await tx.auditLog.create({
          data: {
            businessId,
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
                businessId,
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
    emitCatalogStockState(this.eventEmitter, businessId, changes);
    // After commit: other devices reload (BE-READ-03).
    emitSettingsChanged(
      this.eventEmitter,
      businessId,
      { versions: { inventory: version } },
      ['inventory'],
    );
    return { ...next, version };
  }
}
