import type { Prisma } from '@prisma/client';
import {
  featureSwitchedOn,
  inventorySettingsOf,
  type InventorySettings,
} from '@ocopus/domain';

/**
 * Whether inventory automation runs for a business (inventory-brief §2.4,
 * D24, BE-INV-32): a stock feature must be switched on, and then each
 * automation has its own switch in `settings.inventory`.
 *
 * Pricing v4 (owner decision on PR #490): `simple-stock` tracks stock too.
 * With only it on, a sale takes 1 from the product's (or variant's) own
 * stock per unit, through the same consumption path; recipes, prep and
 * counts stay `inventory` (`full`). With both on, recipes win: the own
 * stock link is just a recipe, so nothing is taken twice.
 */
export interface InventoryFlags {
  /** Stock is tracked: `inventory` or `simple-stock` is switched on. */
  enabled: boolean;
  /** Full inventory (`inventory`): every recipe consumes, not only own stock. */
  full: boolean;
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
  const on = row?.enabledFeatures ?? [];
  const full = on.includes('inventory');
  // `inventory` covers `simple-stock` (featureSwitchedOn reads the alias).
  const enabled = featureSwitchedOn('simple-stock', on);
  const settings = inventorySettingsOf(row?.settings);
  return {
    enabled,
    full,
    settings,
    consumes: enabled && settings.deductFromSales,
  };
}

/** Simple stock only: a sale takes only own-stock links (`isOwnStockRecipe`). */
export function ownStockOnly(flags: Pick<InventoryFlags, 'full'>): boolean {
  return !flags.full;
}

export async function loadInventoryFlags(
  db: Pick<Prisma.TransactionClient, 'business'>,
  businessId: string,
): Promise<InventoryFlags> {
  const row = await db.business.findUnique({
    where: { id: businessId },
    select: { enabledFeatures: true, settings: true },
  });
  return inventoryFlagsOf(row);
}
