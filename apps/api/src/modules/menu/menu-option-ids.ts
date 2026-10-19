import { normaliseNameTranslations } from '@ocopus/domain';
import { v4 as uuidv4 } from 'uuid';
import type {
  MenuItem,
  MenuItemModifier,
  MenuItemModifiers,
  ModifierGroup,
  ModifierGroupOption,
} from './interfaces';

/**
 * Stable modifier option ids (BE-04).
 *
 * Orders, quotes, saved carts and the offline queue reference modifier options
 * by id, and the order paths reject an id the menu no longer has. So an edit
 * must never re-mint the id of an option that still exists:
 *
 *  1. An incoming option whose id is one of this list's existing ids keeps it.
 *  2. Otherwise one whose name matches an existing, unclaimed option of the
 *     same list (case- and space-insensitive) takes that option's id, so a
 *     client that sends fresh ids (or none) for an unchanged option does not
 *     break open carts.
 *  3. Otherwise it is a new option: the client's id is kept when it is unused
 *     anywhere else in the menu, else the server mints one.
 *
 * Ids stay unique across the whole menu, so an order line's option id names
 * exactly one option.
 */

type IncomingOption = { id?: string; name: string };

const normName = (n: string) => n.trim().replace(/\s+/g, ' ').toLowerCase();

export function reconcileOptionIds<T extends IncomingOption>(
  existing: ReadonlyArray<{ id: string; name: string }> | undefined,
  incoming: ReadonlyArray<T>,
  takenElsewhere: ReadonlySet<string>,
  mint: () => string = uuidv4,
): Array<T & { id: string }> {
  const prior = existing ?? [];
  const priorIds = new Set(prior.map((o) => o.id));
  const claimed = new Set<string>();
  const ids: Array<string | undefined> = incoming.map(() => undefined);

  // 1. Same id as an existing option of this list.
  incoming.forEach((opt, i) => {
    if (opt.id && priorIds.has(opt.id) && !claimed.has(opt.id)) {
      ids[i] = opt.id;
      claimed.add(opt.id);
    }
  });

  // 2. Same name as an existing, unclaimed option.
  incoming.forEach((opt, i) => {
    if (ids[i]) return;
    const match = prior.find(
      (o) => !claimed.has(o.id) && normName(o.name) === normName(opt.name),
    );
    if (match) {
      ids[i] = match.id;
      claimed.add(match.id);
    }
  });

  // 3. New option: keep a fresh client id, else mint.
  incoming.forEach((opt, i) => {
    if (ids[i]) return;
    const usable =
      opt.id &&
      !claimed.has(opt.id) &&
      !priorIds.has(opt.id) &&
      !takenElsewhere.has(opt.id);
    const id = usable ? opt.id! : mint();
    ids[i] = id;
    claimed.add(id);
  });

  return incoming.map((opt, i) => ({ ...opt, id: ids[i]! }));
}

/** Every option id in the menu, except the ones of `skip` (an item or group). */
export function menuOptionIds(
  items: ReadonlyArray<MenuItem>,
  groups: ReadonlyArray<ModifierGroup>,
  skip?: { itemId?: string; groupId?: string },
): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.id === skip?.itemId || !item.modifiers) continue;
    for (const list of [
      item.modifiers.sizes,
      item.modifiers.spiceLevels,
      item.modifiers.addOns,
    ]) {
      for (const o of list ?? []) ids.add(o.id);
    }
  }
  for (const group of groups) {
    if (group.id === skip?.groupId) continue;
    for (const o of group.options ?? []) ids.add(o.id);
  }
  return ids;
}

/**
 * An item's modifiers with every priced option id reconciled against the
 * item's stored modifiers. Unpriced lists (preparation, removals) pass through.
 */
export function reconcileItemModifiers(
  existing: MenuItemModifiers | undefined,
  incoming:
    | (Omit<MenuItemModifiers, 'sizes' | 'spiceLevels' | 'addOns'> & {
        sizes?: Array<Omit<MenuItemModifier, 'id'> & { id?: string }>;
        spiceLevels?: Array<Omit<MenuItemModifier, 'id'> & { id?: string }>;
        addOns?: Array<Omit<MenuItemModifier, 'id'> & { id?: string }>;
      })
    | undefined,
  takenElsewhere: ReadonlySet<string>,
  mint?: () => string,
): MenuItemModifiers | undefined {
  if (!incoming) return undefined;
  // One claimed set across the three lists keeps ids unique within the item.
  const taken = new Set(takenElsewhere);
  const pass = <K extends 'sizes' | 'spiceLevels' | 'addOns'>(key: K) => {
    const list = incoming[key];
    if (!list) return undefined;
    // An id held by one of the item's *other* lists must not be reused here.
    for (const other of ['sizes', 'spiceLevels', 'addOns'] as const) {
      if (other === key) continue;
      for (const o of existing?.[other] ?? []) taken.add(o.id);
    }
    const out = reconcileOptionIds(existing?.[key], list, taken, mint);
    for (const o of out) taken.add(o.id);
    return out as MenuItemModifier[];
  };
  return {
    ...incoming,
    ...(incoming.sizes && { sizes: pass('sizes') }),
    ...(incoming.spiceLevels && { spiceLevels: pass('spiceLevels') }),
    ...(incoming.addOns && { addOns: pass('addOns') }),
  } as MenuItemModifiers;
}

/** A modifier group's options with ids reconciled against its stored options. */
export function reconcileGroupOptions(
  existing: ReadonlyArray<ModifierGroupOption> | undefined,
  incoming: ReadonlyArray<
    Omit<ModifierGroupOption, 'id' | 'sortOrder'> & {
      id?: string;
      sortOrder?: number;
    }
  >,
  takenElsewhere: ReadonlySet<string>,
  mint?: () => string,
): ModifierGroupOption[] {
  return reconcileOptionIds(existing, incoming, takenElsewhere, mint).map(
    (opt, index) => ({
      id: opt.id,
      name: opt.name,
      price: opt.price,
      isDefault: opt.isDefault,
      ...(opt.isAvailable === false && { isAvailable: false }),
      sortOrder: opt.sortOrder ?? index + 1,
      // i18n PR 4: the option's name in Hindi / Marathi, normalised.
      ...(() => {
        const t = normaliseNameTranslations(
          (opt as { translations?: unknown }).translations,
        );
        return t ? { translations: t } : {};
      })(),
    }),
  );
}
