import { BadRequestException, NotFoundException } from '@nestjs/common';
import type {
  MenuItem,
  MenuItemVariant,
  MenuItemVariantAxis,
} from './interfaces';
import {
  VARIANT_LIMITS,
  type SetItemVariantsDto,
  type UpdateVariantDto,
  type VariantFieldsDto,
} from './dto/variant.dto';

/**
 * CAT-9: the pure rules of an item's variant set (foundations plan §3.8
 * "CAT-9", retail-plan §2.1). The menu service applies them to the draft
 * under the catalog write lock; the rows, codes and price book follow from
 * the draft like every other catalog edit.
 *
 * - Axes: 1–3, keys unique; a set with variants needs at least one axis.
 * - Each variant has exactly one non-empty value for every axis, and no two
 *   variants share a combination.
 * - Price/MRP are absolute (`null` = the item's); the effective price may not
 *   exceed the effective MRP (an MRP is a ceiling, TAX-2).
 * - SKU/barcode are trimmed; an `EAN13` barcode must carry a valid check
 *   digit. Uniqueness against every item and variant is the catalog's
 *   (`catalog_codes`, a 409).
 */

const trimOrUndefined = (v: string | null | undefined): string | undefined => {
  if (v === null || v === undefined) return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
};

/** GS1 mod-10 check digit of an EAN-13. */
export function validEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  const digits = [...code].map(Number);
  const sum = digits
    .slice(0, 12)
    .reduce((s, d, i) => s + d * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === digits[12];
}

function assertCode(
  barcode: string | undefined,
  format: string | undefined,
  where: string,
): void {
  if (barcode && format?.toUpperCase() === 'EAN13' && !validEan13(barcode)) {
    throw new BadRequestException(
      `${where}: ${barcode} is not a valid EAN-13 (check digit)`,
    );
  }
}

/** The price the variant sells at and its MRP, after inheritance. */
function assertWithinMrp(
  item: Pick<MenuItem, 'price' | 'mrp'>,
  v: Pick<MenuItemVariant, 'price' | 'mrp'>,
  where: string,
): void {
  const price = v.price ?? item.price;
  const mrp = v.mrp ?? item.mrp;
  if (mrp !== undefined && mrp !== null && mrp > 0 && price > mrp) {
    throw new BadRequestException(
      `${where}: price ${price} is above its MRP ${mrp}`,
    );
  }
}

/** Apply `fields` (absent = unchanged, `null` = cleared) to a variant. */
function applyFields(v: MenuItemVariant, fields: VariantFieldsDto): void {
  const set = <K extends keyof MenuItemVariant>(
    key: K,
    value: MenuItemVariant[K] | undefined,
  ) => {
    if (value === undefined) delete v[key];
    else v[key] = value;
  };
  if (fields.price !== undefined) set('price', fields.price ?? undefined);
  // RX-13: an MRP of 0 is "the item's" (it may never lift the item's
  // ceiling: the till would then cap nothing, TAX-2).
  if (fields.mrp !== undefined) set('mrp', fields.mrp || undefined);
  if (fields.sku !== undefined) set('sku', trimOrUndefined(fields.sku));
  if (fields.barcode !== undefined)
    set('barcode', trimOrUndefined(fields.barcode));
  if (fields.barcodeFormat !== undefined)
    set('barcodeFormat', trimOrUndefined(fields.barcodeFormat));
  if (fields.isAvailable !== undefined)
    set('isAvailable', fields.isAvailable ?? undefined);
  if (fields.sortOrder !== undefined) v.sortOrder = fields.sortOrder;
}

/**
 * The item with its variant set replaced by `dto`. `newId` mints ids for new
 * variants. Throws 400 on a broken set, 404 on an id the item doesn't have.
 */
export function withVariantSet(
  item: MenuItem,
  dto: SetItemVariantsDto,
  newId: () => string,
  /** The menu's items: a combo, or an item a combo uses, can't take variants. */
  menuItems: readonly MenuItem[] = [],
): MenuItem {
  if (dto.variants.length > 0) {
    const inCombo = menuItems.some(
      (i) =>
        i.id !== item.id &&
        i.comboComponents?.some((c) => c.menuItemId === item.id),
    );
    if (item.isCombo || inCombo) {
      throw new BadRequestException(
        'A combo, or an item a combo includes, can’t have variants (the combo would sell without a size or colour chosen)',
      );
    }
  }
  const keys = dto.axes.map((a) => a.key);
  if (new Set(keys).size !== keys.length) {
    throw new BadRequestException('Each axis key may appear only once');
  }
  if (dto.variants.length > 0 && dto.axes.length === 0) {
    throw new BadRequestException('Variants need at least one axis');
  }
  if (dto.variants.length === 0) {
    const plain: MenuItem = { ...item };
    delete plain.variantAxes;
    delete plain.variants;
    return plain;
  }
  const existing = new Map((item.variants ?? []).map((v) => [v.id, v]));
  const seenIds = new Set<string>();
  const combos = new Set<string>();
  const variants = dto.variants.map((input, index): MenuItemVariant => {
    const where = `Variant ${index + 1}`;
    if (input.id !== undefined) {
      if (!existing.has(input.id)) {
        throw new NotFoundException(`${where}: no variant ${input.id}`);
      }
      if (seenIds.has(input.id)) {
        throw new BadRequestException(`${where}: ${input.id} appears twice`);
      }
      seenIds.add(input.id);
    }
    const values: Record<string, string> = {};
    for (const [k, raw] of Object.entries(input.values ?? {})) {
      if (!keys.includes(k)) {
        throw new BadRequestException(`${where}: no axis "${k}"`);
      }
      const value = typeof raw === 'string' ? raw.trim() : '';
      if (value === '' || value.length > VARIANT_LIMITS.valueLength) {
        throw new BadRequestException(
          `${where}: "${k}" needs a value of 1–${VARIANT_LIMITS.valueLength} characters`,
        );
      }
      values[k] = value;
    }
    for (const k of keys) {
      if (values[k] === undefined) {
        throw new BadRequestException(`${where}: missing a value for "${k}"`);
      }
    }
    const combo = JSON.stringify(keys.map((k) => values[k].toLowerCase()));
    if (combos.has(combo)) {
      throw new BadRequestException(
        `${where}: ${keys.map((k) => values[k]).join(' / ')} appears twice`,
      );
    }
    combos.add(combo);
    const base = input.id !== undefined ? existing.get(input.id) : undefined;
    const v: MenuItemVariant = base
      ? { ...base, values }
      : { id: newId(), values, sortOrder: index };
    delete v.version;
    applyFields(v, input);
    if (input.sortOrder === undefined && !base) v.sortOrder = index;
    assertCode(v.barcode, v.barcodeFormat, where);
    assertWithinMrp(item, v, where);
    return v;
  });
  const variantAxes: MenuItemVariantAxis[] = dto.axes.map((a) => ({
    key: a.key,
    label: a.label.trim(),
  }));
  return { ...item, variantAxes, variants };
}

/** The item with one variant patched (`UpdateVariantDto`). */
export function withVariantPatched(
  item: MenuItem,
  variantId: string,
  dto: UpdateVariantDto,
): MenuItem {
  const index = (item.variants ?? []).findIndex((v) => v.id === variantId);
  if (index === -1) {
    throw new NotFoundException(`Variant ${variantId} not found`);
  }
  const v: MenuItemVariant = { ...item.variants[index] };
  delete v.version;
  applyFields(v, dto);
  assertCode(v.barcode, v.barcodeFormat, 'Variant');
  assertWithinMrp(item, v, 'Variant');
  const variants = [...item.variants];
  variants[index] = v;
  return { ...item, variants };
}

/**
 * The item without one variant. Removing the last one makes it a plain
 * item again (its axes go too).
 */
export function withoutVariant(item: MenuItem, variantId: string): MenuItem {
  const variants = (item.variants ?? []).filter((v) => v.id !== variantId);
  if (variants.length === (item.variants ?? []).length) {
    throw new NotFoundException(`Variant ${variantId} not found`);
  }
  if (variants.length > 0) return { ...item, variants };
  const plain: MenuItem = { ...item };
  delete plain.variantAxes;
  delete plain.variants;
  return plain;
}
