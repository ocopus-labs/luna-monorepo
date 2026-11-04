import { BadRequestException } from '@nestjs/common';
import { resolveAttachedModifierGroups } from 'src/lib/common/utils/item-modifier-groups.util';
import type { MenuItem, ModifierGroup } from './interfaces';

/**
 * Plain item fields a create or update copies from the DTO. Everything else
 * on the item is either server-owned (`id`, timestamps, `foodCost`) or needs
 * resolving (`image`, `modifiers`, `modifierGroupIds`, `comboComponents`,
 * `ingredients`), so a body can never overwrite an id or a timestamp, and a
 * field added to the DTO but not here fails the round-trip spec (BE-18).
 */
export const ITEM_PLAIN_FIELDS = [
  'name',
  'description',
  'price',
  'categoryId',
  'isAvailable',
  'isVegetarian',
  'isVegan',
  'isGlutenFree',
  'requiresKitchen',
  'isCombo',
  'preparationTime',
  'sortOrder',
  'taxCode',
  'taxCategory',
  'customTaxRate',
  'barcode',
  'barcodeFormat',
  'sku',
  'styleCode',
  'durationMinutes',
  'bufferBeforeMinutes',
  'bufferAfterMinutes',
  'eligibleStaffIds',
  'requiresResource',
  'eligibleResourceIds',
] as const satisfies ReadonlyArray<keyof MenuItem>;

/** The fields resolved by the service rather than copied. */
export const ITEM_RESOLVED_FIELDS = [
  'image',
  'imageCredit',
  'modifiers',
  'modifierGroupIds',
  'comboComponents',
  'ingredients',
] as const satisfies ReadonlyArray<keyof MenuItem>;

/**
 * The photo credit follows its photo: a new photo takes the credit sent
 * with it (none = our own photo, so an old credit is cleared), a removed
 * photo drops it, and with the photo untouched an explicit credit (or
 * `null`) applies. A credit without any photo is never kept.
 */
export function applyImageCredit(
  item: MenuItem,
  dto: { imageCredit?: string | null },
  image: string | null | undefined,
): void {
  const credit = dto.imageCredit?.trim() || null;
  if (image === null) delete item.imageCredit;
  else if (image !== undefined || dto.imageCredit !== undefined) {
    if (credit) item.imageCredit = credit.slice(0, 200);
    else delete item.imageCredit;
  }
  if (!item.image) delete item.imageCredit;
}

/**
 * Copy `fields` from a DTO diff onto `target`: an absent key is left alone, a
 * `null` removes the field (so "cleared" persists and the response omits it),
 * anything else is set.
 */
export function applyDiff<T extends object>(
  target: T,
  diff: object,
  fields: ReadonlyArray<keyof T & string>,
): T {
  const source = diff as Record<string, unknown>;
  const out = target as Record<string, unknown>;
  for (const key of fields) {
    if (!(key in source) || source[key] === undefined) continue;
    if (source[key] === null) delete out[key];
    else out[key] = source[key];
  }
  return target;
}

/** The attached groups, resolved in the item's order; dangling ids skipped. */
export function resolveItemModifierGroups(
  item: Pick<MenuItem, 'modifierGroupIds'>,
  groups: ReadonlyArray<ModifierGroup>,
): ModifierGroup[] {
  return resolveAttachedModifierGroups(item, groups);
}

/**
 * Selection rules a saved group must satisfy (CAT-FR-34):
 * 0 ≤ min ≤ max ≤ option count; required ⇒ min ≥ 1 when min is set;
 * at most one default on a single-select group.
 */
export function assertModifierGroupRules(group: ModifierGroup): void {
  const count = group.options.length;
  const { minSelections: min, maxSelections: max } = group;
  if (min !== undefined && min > count) {
    throw new BadRequestException(
      `minSelections (${min}) can't exceed the number of options (${count})`,
    );
  }
  if (max !== undefined && max > count) {
    throw new BadRequestException(
      `maxSelections (${max}) can't exceed the number of options (${count})`,
    );
  }
  if (min !== undefined && max !== undefined && min > max) {
    throw new BadRequestException(
      `minSelections (${min}) can't exceed maxSelections (${max})`,
    );
  }
  if (group.required && min === 0) {
    throw new BadRequestException(
      'A required group needs minSelections of at least 1',
    );
  }
  if (
    !group.multiSelect &&
    group.options.filter((o) => o.isDefault).length > 1
  ) {
    throw new BadRequestException(
      'A single-select group can have at most one default option',
    );
  }
}

/** Escape `%`, `_` and `\` so user text matches literally inside ILIKE. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export const ITEMS_DEFAULT_LIMIT = 50;
export const ITEMS_MAX_LIMIT = 200;

/** Page/offset/limit normalised: `offset` wins over `page`. */
export function itemsPage(options?: {
  limit?: number;
  offset?: number;
  page?: number;
}): { limit: number; offset: number; page: number } {
  const limit = Math.min(
    Math.max(Math.trunc(options?.limit ?? ITEMS_DEFAULT_LIMIT), 1),
    ITEMS_MAX_LIMIT,
  );
  const offset =
    options?.offset !== undefined
      ? Math.max(Math.trunc(options.offset), 0)
      : (Math.max(Math.trunc(options?.page ?? 1), 1) - 1) * limit;
  return { limit, offset, page: Math.floor(offset / limit) + 1 };
}
