import { BadRequestException } from '@nestjs/common';

/**
 * The order-item modifier contract (docs/frontend/prd/_inputs/
 * order-item-contract.md), shared by POS, online and QR so every channel
 * accepts exactly the same carts (CUS-17):
 *
 *  - `size`, `spiceLevel` and each `addOns[]` entry is an option object whose
 *    `id` is a real option of THIS item (its own `sizes` / `spiceLevels` /
 *    `addOns`) or of any of the menu's modifier groups;
 *  - its `price` equals that option's current price.
 *
 * Unknown ids (names alone, generated ids, another item's option) and wrong
 * prices are a readable 400. Unpriced fields (preparation, removals,
 * specialInstructions) are not checked here.
 */

interface MenuOption {
  id: string;
  price: number;
}

export interface ModifierMenuItem {
  name: string;
  modifiers?: {
    sizes?: MenuOption[];
    spiceLevels?: MenuOption[];
    addOns?: MenuOption[];
  } | null;
}

export interface ModifierMenuGroup {
  options?: MenuOption[];
}

interface SubmittedOption {
  id?: string;
  name?: string;
  price?: number;
}

export interface SubmittedModifiers {
  size?: SubmittedOption | null;
  spiceLevel?: SubmittedOption | null;
  addOns?: SubmittedOption[] | null;
}

const PRICE_EPSILON = 0.005;

function check(
  kind: 'size modifier' | 'spice modifier' | 'add-on',
  priceLabel: string,
  submitted: SubmittedOption,
  allowed: ReadonlyMap<string, number>,
  itemName: string,
): void {
  const label = submitted.name ?? submitted.id ?? '';
  const expected = submitted.id ? allowed.get(submitted.id) : undefined;
  if (expected === undefined) {
    throw new BadRequestException(
      `Unknown ${kind} "${label}" for "${itemName}"`,
    );
  }
  const price = Number(submitted.price);
  if (!Number.isFinite(price) || Math.abs(price - expected) > PRICE_EPSILON) {
    throw new BadRequestException(
      `Price mismatch for ${priceLabel} "${label}": submitted ${submitted.price}, actual ${expected}`,
    );
  }
}

function lookup(
  own: MenuOption[] | undefined,
  groupOptions: ReadonlyMap<string, number>,
): Map<string, number> {
  const map = new Map(groupOptions);
  for (const o of own ?? []) map.set(o.id, Number(o.price));
  return map;
}

/** Index of every modifier-group option id → price, built once per request. */
export function groupOptionPrices(
  groups: ReadonlyArray<ModifierMenuGroup> | null | undefined,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const g of groups ?? []) {
    for (const o of g.options ?? []) map.set(o.id, Number(o.price));
  }
  return map;
}

/** Throws a 400 when a submitted modifier breaks the contract above. */
export function assertModifiersMatchMenu(
  menuItem: ModifierMenuItem,
  groupPrices: ReadonlyMap<string, number>,
  modifiers: SubmittedModifiers | null | undefined,
): void {
  if (!modifiers) return;
  const own = menuItem.modifiers ?? {};
  if (modifiers.size) {
    check(
      'size modifier',
      'size',
      modifiers.size,
      lookup(own.sizes, groupPrices),
      menuItem.name,
    );
  }
  if (modifiers.spiceLevel) {
    check(
      'spice modifier',
      'spice level',
      modifiers.spiceLevel,
      lookup(own.spiceLevels, groupPrices),
      menuItem.name,
    );
  }
  if (modifiers.addOns?.length) {
    const allowed = lookup(own.addOns, groupPrices);
    for (const addOn of modifiers.addOns) {
      check('add-on', 'add-on', addOn, allowed, menuItem.name);
    }
  }
}
