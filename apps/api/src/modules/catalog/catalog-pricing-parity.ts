import {
  isOrderItemInvalidError,
  lineTaxInfo,
  priceSubmittedLines,
  type PricingMenu,
  type SubmittedLine,
} from '@ocopus/domain';
import { canonicalMenu, stableStringify } from './catalog-normalise';

/**
 * Order-pricing parity (CAT-2, foundations plan §3.8): the same submitted
 * lines priced over the JSON menu and over the menu assembled from rows must
 * give the same lines, or fail with the same `ORDER_ITEM_INVALID` reason.
 * The pricer is `@ocopus/domain`'s `priceSubmittedLines`, which the API's
 * wrapper (`order-line-pricing.ts`) only re-shapes into a 400.
 */

type Loose = Record<string, unknown>;
const isObj = (v: unknown): v is Loose =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const objects = (v: unknown): Loose[] =>
  Array.isArray(v) ? v.filter(isObj) : [];

/** One result, comparable across menus. */
function outcome(
  menu: PricingMenu,
  lines: readonly SubmittedLine[],
  allowUnavailable: boolean,
): string {
  try {
    const priced = priceSubmittedLines(menu, lines, { allowUnavailable });
    return stableStringify(
      priced.map((l) => ({
        ...l,
        // The menu item rides along; compare it under the normaliser.
        menuItem: canonicalMenu({ items: [l.menuItem] }).items,
      })),
    );
  } catch (e) {
    if (isOrderItemInvalidError(e)) {
      return stableStringify({ error: e.message, details: e.details });
    }
    return stableStringify({ thrown: String(e) });
  }
}

export interface PricingMismatch {
  lines: SubmittedLine[];
  allowUnavailable: boolean;
  left: string;
  right: string;
}

/** Price `carts` over both menus (strict and `allowUnavailable`). */
export function comparePricing(
  left: PricingMenu,
  right: PricingMenu,
  carts: readonly SubmittedLine[][],
): { checked: number; mismatches: PricingMismatch[] } {
  const mismatches: PricingMismatch[] = [];
  let checked = 0;
  for (const lines of carts) {
    for (const allowUnavailable of [false, true]) {
      checked++;
      const l = outcome(left, lines, allowUnavailable);
      const r = outcome(right, lines, allowUnavailable);
      if (l !== r)
        mismatches.push({ lines, allowUnavailable, left: l, right: r });
    }
  }
  return { checked, mismatches };
}

/** The tax contexts the per-item tax check runs (`lineTaxInfo`). */
const TAX_CASES = [
  {
    context: { mode: 'regime', regime: 'gst_india', regionCode: '27' },
    defaults: { regimeDefaultRate: 5, flatRate: 0 },
  },
  {
    context: { mode: 'flat' },
    defaults: { regimeDefaultRate: 5, flatRate: 5 },
  },
] as const;

/**
 * Per-item tax parity: `lineTaxInfo` (what `OrderService.resolveTax` and the
 * offline reducer apply) gives the same rate and code over both menus for
 * every item, read the way the order path reads it (last copy of an id
 * wins, as `new Map(items)` does).
 */
export function compareTax(
  left: unknown,
  right: unknown,
): { checked: number; mismatches: string[] } {
  const byId = (m: unknown) =>
    new Map(
      objects(isObj(m) ? m.items : undefined).map((i) => [
        JSON.stringify(i.id),
        i,
      ]),
    );
  const l = byId(left);
  const r = byId(right);
  const mismatches: string[] = [];
  let checked = 0;
  for (const id of new Set([...l.keys(), ...r.keys()])) {
    for (const t of TAX_CASES) {
      checked++;
      const tax = (item: Loose | undefined) =>
        stableStringify(lineTaxInfo(t.context, item, t.defaults));
      const a = tax(l.get(id));
      const b = tax(r.get(id));
      if (a !== b) mismatches.push(`${id} (${t.context.mode}): ${a} → ${b}`);
    }
  }
  return { checked, mismatches };
}

const fresh = (o: Loose) => ({
  id: o.id as string,
  ...(typeof o.name === 'string' && { name: o.name }),
  price: Number(o.price ?? 0),
});
const available = (v: unknown) =>
  objects(v).filter((o) => o.isAvailable !== false);

/**
 * Carts that exercise every item of a menu: each item alone (submitted at
 * its menu price), then with its last size and spice level, its first two
 * add-ons and the first option of every attached library group, then the
 * same with the first (possibly unavailable) option of each list.
 */
export function cartsFor(menu: unknown): SubmittedLine[][] {
  const data = isObj(menu) ? menu : {};
  const groups = new Map(
    objects(data.modifierGroups).map((g) => [g.id as string, g]),
  );
  const carts: SubmittedLine[][] = [];
  for (const item of objects(data.items)) {
    if (typeof item.id !== 'string') continue;
    const basePrice = Number(item.price);
    const base: SubmittedLine = {
      menuItemId: item.id,
      quantity: 2,
      ...(Number.isFinite(basePrice) && { basePrice }),
    };
    carts.push([base]);
    // CAT-9: one cart per variant (its own price or the item's), the
    // unavailable ones too, so a variant price / override drift is caught.
    for (const v of objects(item.variants)) {
      if (typeof v.id !== 'string') continue;
      const own =
        v.price === undefined || v.price === null ? basePrice : Number(v.price);
      carts.push([
        {
          menuItemId: item.id,
          quantity: 1,
          variantId: v.id,
          ...(Number.isFinite(own) && { basePrice: own }),
        },
      ]);
    }
    const mods = isObj(item.modifiers) ? item.modifiers : {};
    const groupIds = Array.isArray(item.modifierGroupIds)
      ? item.modifierGroupIds.filter((g): g is string => typeof g === 'string')
      : [];
    if (!Object.keys(mods).length && !groupIds.length) continue;
    for (const pick of ['available', 'first'] as const) {
      const listOf = (v: unknown) =>
        pick === 'available' ? available(v) : objects(v);
      const sizes = listOf(mods.sizes);
      const spice = listOf(mods.spiceLevels);
      const addOns = listOf(mods.addOns).slice(0, 2).map(fresh);
      for (const gid of groupIds) {
        const opt = listOf(groups.get(gid)?.options)[0];
        if (opt) addOns.push(fresh(opt));
      }
      const modifiers: Loose = {};
      if (sizes.length)
        modifiers.size = fresh(
          sizes[pick === 'available' ? sizes.length - 1 : 0],
        );
      if (spice.length)
        modifiers.spiceLevel = fresh(
          spice[pick === 'available' ? spice.length - 1 : 0],
        );
      if (addOns.length) modifiers.addOns = addOns;
      if (Object.keys(modifiers).length) {
        carts.push([{ ...base, quantity: 1, modifiers }]);
      }
    }
  }
  return carts;
}
