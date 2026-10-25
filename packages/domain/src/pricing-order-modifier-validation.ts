import { resolveAttachedModifierGroups } from './pricing-modifier-groups';

/**
 * The order-item modifier contract (docs/frontend/prd/_inputs/
 * order-item-contract.md), shared by POS, online and QR so every channel
 * accepts exactly the same carts (CUS-17).
 *
 *  - `size`, `spiceLevel` and each `addOns[]` entry is an option object whose
 *    `id` is a real option of THIS item: one of its own `sizes` /
 *    `spiceLevels` / `addOns`, or an option of a modifier group attached to
 *    the item (`modifierGroupIds`, BE-43). A group the item doesn't carry is
 *    not an option of the item, even if it is on the menu.
 *  - The option must be available (`isAvailable !== false`).
 *  - A submitted `price` must equal the option's current price. The price the
 *    order is charged is always the menu's: the submitted one is only a
 *    staleness check, so a cart built from an old menu fails loudly instead
 *    of being re-priced behind the cashier's back.
 *  - The same option can't be picked twice on one line.
 *  - Each attached group's selection rules hold: at least `minSelections`
 *    (a `required` group: at least 1), at most `maxSelections` (a
 *    single-select group: at most 1).
 *
 * Violations are a 400 `ORDER_ITEM_INVALID` with a readable message and
 * `details` naming the line, the option or group, and a `reason`, so the POS
 * can flag the offending line. Unpriced fields (preparation, removals,
 * specialInstructions) are copied through unchecked.
 */

export interface MenuOption {
  id: string;
  name?: string;
  price: number;
  isAvailable?: boolean;
}

export interface ModifierMenuGroup {
  id: string;
  name?: string;
  required?: boolean;
  multiSelect?: boolean;
  minSelections?: number;
  maxSelections?: number;
  options?: MenuOption[];
}

export interface ModifierMenuItem {
  id?: string;
  name: string;
  modifiers?: {
    sizes?: MenuOption[];
    spiceLevels?: MenuOption[];
    addOns?: MenuOption[];
  } | null;
  modifierGroupIds?: string[] | null;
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
  preparation?: string[] | null;
  removals?: string[] | null;
  specialInstructions?: string | null;
}

/** An option as stored on the order: the menu's id, name and price. */
export interface ResolvedOption {
  id: string;
  name: string;
  price: number;
}

export interface ResolvedModifiers {
  size?: ResolvedOption;
  spiceLevel?: ResolvedOption;
  addOns?: ResolvedOption[];
  preparation?: string[];
  removals?: string[];
  specialInstructions?: string;
}

export type OrderItemInvalidReason =
  | 'item_not_found'
  | 'item_unavailable'
  | 'item_price_changed'
  | 'combo_component_unavailable'
  | 'option_unknown'
  | 'option_unavailable'
  | 'option_price_changed'
  | 'option_duplicate'
  | 'group_min_selections'
  | 'group_max_selections'
  /** TAX-2: the selling price (item + options, per unit) is above the item's MRP. */
  | 'price_above_mrp'
  /** CAT-9: the item is sold by variant (size × colour) and the line names none. */
  | 'variant_required'
  /** CAT-9: the line names a variant the item doesn't have (or the item has none). */
  | 'variant_unknown'
  /** CAT-9: the line's variant is switched off. */
  | 'variant_unavailable';

export interface OrderItemInvalidDetails {
  reason: OrderItemInvalidReason;
  /** Index of the line in the request's `items`. */
  lineIndex?: number;
  menuItemId?: string;
  optionId?: string;
  groupId?: string;
  /** CAT-9: the line's variant (`variant_*` reasons, a stale variant price). */
  variantId?: string;
  /** TAX-2 `price_above_mrp`: the item's MRP and the unit price asked. */
  mrp?: number;
  unitPrice?: number;
}

/**
 * The one error every cart-contract violation throws. Plain (no framework):
 * the API turns it into a 400 `ORDER_ITEM_INVALID`, a device shows it on
 * the offending line.
 */
export class OrderItemInvalidError extends Error {
  readonly code = 'ORDER_ITEM_INVALID' as const;
  constructor(
    message: string,
    readonly details: OrderItemInvalidDetails,
  ) {
    super(message);
    this.name = 'OrderItemInvalidError';
  }
}

export function isOrderItemInvalidError(
  e: unknown,
): e is OrderItemInvalidError {
  return (
    e instanceof OrderItemInvalidError ||
    (e instanceof Error &&
      e.name === 'OrderItemInvalidError' &&
      (e as { code?: unknown }).code === 'ORDER_ITEM_INVALID')
  );
}

export function orderItemInvalid(
  message: string,
  details: OrderItemInvalidDetails,
): OrderItemInvalidError {
  return new OrderItemInvalidError(message, details);
}

const PRICE_EPSILON = 0.005;

type Slot = 'size' | 'spiceLevel' | 'addOns';

const SLOT_LABEL: Record<Slot, { kind: string; price: string }> = {
  size: { kind: 'size modifier', price: 'size' },
  spiceLevel: { kind: 'spice modifier', price: 'spice level' },
  addOns: { kind: 'add-on', price: 'add-on' },
};

const OWN_LIST: Record<Slot, 'sizes' | 'spiceLevels' | 'addOns'> = {
  size: 'sizes',
  spiceLevel: 'spiceLevels',
  addOns: 'addOns',
};

/** Selection bounds of a group, with the catalog's defaults applied. */
export function groupSelectionBounds(group: ModifierMenuGroup): {
  min: number;
  max: number;
} {
  const min = group.minSelections ?? (group.required ? 1 : 0);
  const max =
    group.maxSelections ?? (group.multiSelect ? Number.POSITIVE_INFINITY : 1);
  return { min, max };
}

const plural = (n: number) => (n === 1 ? 'choice' : 'choices');

/**
 * Resolve a line's submitted modifiers against the menu and return them as
 * the menu has them, plus the per-unit modifier price. Throws a 400
 * `ORDER_ITEM_INVALID` on any contract violation (see the file comment).
 *
 * `invoicingDoneWork` (appointment checkout, `allowUnavailableItems`) lifts
 * the rules about what may be *ordered now*: option availability and group
 * minimums / required groups. The work was already done, so it must stay
 * billable. Option ids, prices, duplicates and group maximums still apply.
 */
export function resolveLineModifiers(
  menuItem: ModifierMenuItem,
  menuGroups: ReadonlyArray<ModifierMenuGroup> | null | undefined,
  submitted: SubmittedModifiers | null | undefined,
  lineIndex?: number,
  invoicingDoneWork = false,
): { modifiers?: ResolvedModifiers; unitPrice: number } {
  const attached = resolveAttachedModifierGroups(menuItem, menuGroups);
  const groupOf = new Map<
    string,
    { group: ModifierMenuGroup; option: MenuOption }
  >();
  for (const group of attached) {
    for (const option of group.options ?? []) {
      groupOf.set(option.id, { group, option });
    }
  }
  const base = { lineIndex, menuItemId: menuItem.id };
  const picked = new Set<string>();
  const perGroup = new Map<string, number>();
  let unitPrice = 0;

  const resolve = (slot: Slot, sub: SubmittedOption): ResolvedOption => {
    const label = sub.name ?? sub.id ?? '';
    const own = (menuItem.modifiers?.[OWN_LIST[slot]] ?? []).find(
      (o) => sub.id !== undefined && o.id === sub.id,
    );
    const inGroup = own ? undefined : sub.id ? groupOf.get(sub.id) : undefined;
    const option = own ?? inGroup?.option;
    if (!option) {
      throw orderItemInvalid(
        `Unknown ${SLOT_LABEL[slot].kind} "${label}" for "${menuItem.name}"`,
        { ...base, reason: 'option_unknown', optionId: sub.id },
      );
    }
    const name = option.name ?? label;
    if (option.isAvailable === false && !invoicingDoneWork) {
      throw orderItemInvalid(
        `"${name}" is currently unavailable for "${menuItem.name}"`,
        { ...base, reason: 'option_unavailable', optionId: option.id },
      );
    }
    if (picked.has(option.id)) {
      throw orderItemInvalid(
        `"${name}" is selected more than once for "${menuItem.name}"`,
        { ...base, reason: 'option_duplicate', optionId: option.id },
      );
    }
    picked.add(option.id);
    const actual = Number(option.price);
    if (sub.price !== undefined && sub.price !== null) {
      const sent = Number(sub.price);
      if (!Number.isFinite(sent) || Math.abs(sent - actual) > PRICE_EPSILON) {
        throw orderItemInvalid(
          `Price mismatch for ${SLOT_LABEL[slot].price} "${label}": submitted ${sub.price}, actual ${actual}`,
          { ...base, reason: 'option_price_changed', optionId: option.id },
        );
      }
    }
    if (inGroup) {
      const g = inGroup.group.id;
      perGroup.set(g, (perGroup.get(g) ?? 0) + 1);
    }
    unitPrice += actual;
    return { id: option.id, name, price: actual };
  };

  const out: ResolvedModifiers = {};
  if (submitted?.size) out.size = resolve('size', submitted.size);
  if (submitted?.spiceLevel) {
    out.spiceLevel = resolve('spiceLevel', submitted.spiceLevel);
  }
  if (submitted?.addOns?.length) {
    out.addOns = submitted.addOns.map((a) => resolve('addOns', a));
  }

  // Every attached group's rules, including the groups nothing was picked
  // from: that is how a required group with no choice is caught.
  for (const group of attached) {
    const count = perGroup.get(group.id) ?? 0;
    const { min, max } = groupSelectionBounds(group);
    const groupName = group.name ?? group.id;
    if (count < min && !invoicingDoneWork) {
      throw orderItemInvalid(
        `"${menuItem.name}" needs at least ${min} ${plural(min)} from "${groupName}"`,
        { ...base, reason: 'group_min_selections', groupId: group.id },
      );
    }
    if (count > max) {
      throw orderItemInvalid(
        `"${menuItem.name}" allows at most ${max} ${plural(max)} from "${groupName}"`,
        { ...base, reason: 'group_max_selections', groupId: group.id },
      );
    }
  }

  if (submitted?.preparation) out.preparation = [...submitted.preparation];
  if (submitted?.removals) out.removals = [...submitted.removals];
  if (submitted?.specialInstructions) {
    out.specialInstructions = submitted.specialInstructions;
  }

  return {
    ...(submitted && { modifiers: out }),
    unitPrice: Math.round(unitPrice * 100) / 100,
  };
}
