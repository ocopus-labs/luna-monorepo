import type { Prisma } from '@prisma/client';
import { inventorySettingsOf, type InventorySettings } from '@ocopus/domain';

/**
 * Whether inventory automation runs for a business (inventory-brief §2.4,
 * D24, BE-INV-32): the `inventory` feature must be enabled, and then each
 * automation has its own switch in `settings.inventory`.
 */
export interface InventoryFlags {
  /** The `inventory` business feature is on. */
  enabled: boolean;
  settings: InventorySettings;
  /** Sales take their recipes from stock. */
  consumes: boolean;
}

export function inventoryFlagsOf(
  row: {
    enabledFeatures?: readonly string[] | null;
    settings?: unknown;
  } | null,
): InventoryFlags {
  const enabled = !!row?.enabledFeatures?.includes('inventory');
  const settings = inventorySettingsOf(row?.settings);
  return { enabled, settings, consumes: enabled && settings.deductFromSales };
}

export async function loadInventoryFlags(
  db: Pick<Prisma.TransactionClient, 'restaurant'>,
  restaurantId: string,
): Promise<InventoryFlags> {
  const row = await db.restaurant.findUnique({
    where: { id: restaurantId },
    select: { enabledFeatures: true, settings: true },
  });
  return inventoryFlagsOf(row);
}
