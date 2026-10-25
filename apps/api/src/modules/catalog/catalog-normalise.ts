import { KNOWN_KEYS, removalNames, toTimestamp } from './catalog-shape';

/**
 * The parity normaliser (CAT-2, foundations plan §3.8): what "the rows
 * assemble to the same menu" means. `canonicalMenu` maps a menu-like value
 * (a `MenuData` blob, a `MenuResponse`, a `PriceBook`) to one canonical JSON
 * value; two menus are at parity when their canonical forms are deep-equal.
 *
 * Rules (what the wire comparison treats as equal; everything else is
 * compared exactly). The normaliser is NOT the money check: order pricing
 * and tax are compared separately by `comparePricing` / `compareTax` over the
 * raw values, and the backfill refuses to write a business that fails
 * either (`menuParity`).
 *
 *  1. Key order is ignored.
 *  2. `null` ≡ absent, for every field (`requiresKitchen` null ≡ absent ≡
 *     "the category decides", the plan's rule).
 *  3. Numeric strings ≡ numbers in numeric fields (as `priceBookOf` and
 *     `Number(menuItem.price)` read them).
 *  4. Timestamps are compared as instants (`createdAt`, `updatedAt`,
 *     `lastPublished`).
 *  5. Defaults the rows must store for a NOT NULL column: `sortOrder` 0,
 *     `isCombo` false, `required` / `multiSelect` false, category and quick
 *     group `isActive` true and `name` "", combo component `quantity` 1;
 *     empty lists (`modifierGroupIds`, `comboComponents`, `eligibleStaffIds`,
 *     `eligibleResourceIds`, `itemIds`) ≡ absent; `modifiers: {}` ≡ absent;
 *     `posLayout` without tabs ≡ absent; top-level sections absent ≡ [].
 *     Item, option, library group and combo component `price` / `name` have
 *     no default: a missing one is a difference.
 *  6. Entity arrays (categories, items, library groups, options, quick
 *     groups, tabs) are compared as sets keyed by id, in a canonical order.
 *     The rows keep `sortOrder` and creation time, which is what every
 *     client sorts by (POS: category, sortOrder, name); raw array-order drift
 *     is reported separately by the parity tool. Ordered lists stay ordered
 *     (`modifierGroupIds`, `itemIds`, `comboComponents`, `preparation`,
 *     `removals`).
 *  7. `eligibleStaffIds` / `eligibleResourceIds` are sets (sorted): readers
 *     only test membership, and the outlet rows have no position. Repeated
 *     entries in `modifierGroupIds` / `itemIds` (G1 leftovers) compare
 *     de-duplicated.
 *  7a. Legacy `modifiers.removals` stored as option objects
 *     (`{ id, name, price: 0, … }`) ≡ the list of their names
 *     (`removalNames`), which is what the rows store and every client reads.
 *  8. Keys the backfill moves to `catalog_backfill_leftovers` (unknown keys,
 *     the superseded `ingredients`) are dropped from both sides.
 */

type Loose = Record<string, unknown>;

const isObj = (v: unknown): v is Loose =>
  !!v && typeof v === 'object' && !Array.isArray(v);

const NUMERIC = new Set([
  'price',
  'sortOrder',
  'customTaxRate',
  'preparationTime',
  'foodCost',
  'durationMinutes',
  'bufferBeforeMinutes',
  'bufferAfterMinutes',
  'commissionValue',
  'minSelections',
  'maxSelections',
  'quantity',
  'mrp',
]);
const TIMESTAMPS = new Set(['createdAt', 'updatedAt', 'lastPublished']);

function num(v: unknown): unknown {
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return v;
}

/** Drop null/undefined, coerce numeric strings and timestamps, keep known keys. */
function clean(raw: unknown, known?: ReadonlySet<string>): Loose {
  if (!isObj(raw)) return {};
  const out: Loose = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined) continue;
    if (known && !known.has(k)) continue;
    if (NUMERIC.has(k)) out[k] = num(v);
    else if (TIMESTAMPS.has(k)) out[k] = toTimestamp(v) ?? v;
    else out[k] = v;
  }
  return out;
}

function withDefaults(o: Loose, defaults: Loose): Loose {
  for (const [k, v] of Object.entries(defaults)) {
    if (o[k] === undefined) o[k] = v;
  }
  return o;
}

function dropEmptyList(o: Loose, key: string): void {
  if (Array.isArray(o[key]) && (o[key] as unknown[]).length === 0)
    delete o[key];
}

const str = (v: unknown): string =>
  typeof v === 'string' ? v : (JSON.stringify(v) ?? '');

function sortEntities(list: Loose[], ...keys: string[]): Loose[] {
  return [...list].sort((a, b) => {
    for (const k of keys) {
      const x = a[k];
      const y = b[k];
      if (typeof x === 'number' && typeof y === 'number') {
        if (x !== y) return x - y;
      } else {
        const sx = str(x);
        const sy = str(y);
        if (sx !== sy) return sx < sy ? -1 : 1;
      }
    }
    // Last resort: the whole value, so duplicates (G1) still compare stably.
    const sa = stableStringify(a);
    const sb = stableStringify(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });
}

const objects = (v: unknown): Loose[] =>
  Array.isArray(v) ? v.filter(isObj) : [];

function canonOption(raw: unknown): Loose {
  return withDefaults(clean(raw, KNOWN_KEYS.option), { sortOrder: 0 });
}

function canonOptions(v: unknown): Loose[] {
  return sortEntities(objects(v).map(canonOption), 'id');
}

function canonItem(raw: unknown): Loose {
  const o = withDefaults(clean(raw, KNOWN_KEYS.item), {
    sortOrder: 0,
    isCombo: false,
  });
  if (isObj(o.modifiers)) {
    const m = clean(o.modifiers, KNOWN_KEYS.modifiers);
    for (const slot of ['sizes', 'spiceLevels', 'addOns']) {
      if (Array.isArray(m[slot])) m[slot] = canonOptions(m[slot]);
    }
    // Legacy object removals ≡ their names (the rows store the names).
    const removals = removalNames(m.removals);
    if (removals) m.removals = removals;
    if (Object.keys(m).length) o.modifiers = m;
    else delete o.modifiers;
  } else if (o.modifiers !== undefined && !isObj(o.modifiers)) {
    delete o.modifiers; // not storable; a leftover (G7)
  }
  if (Array.isArray(o.comboComponents)) {
    // Non-object entries are kept (they make a combo unsellable today).
    o.comboComponents = (o.comboComponents as unknown[]).map((cc) =>
      isObj(cc)
        ? withDefaults(clean(cc, KNOWN_KEYS.combo), { quantity: 1 })
        : cc,
    );
  }
  // CAT-9: axes are ordered (a missing label is the key, as stored);
  // variants are a set keyed by id, their values a plain string map.
  if (Array.isArray(o.variantAxes)) {
    o.variantAxes = objects(o.variantAxes).map((a) => {
      const x = clean(a, KNOWN_KEYS.axis);
      return { ...x, label: x.label ?? x.key };
    });
  }
  if (Array.isArray(o.variants)) {
    o.variants = sortEntities(
      objects(o.variants).map((v) => {
        const x = withDefaults(clean(v, KNOWN_KEYS.variant), { sortOrder: 0 });
        const values = clean(x.values);
        if (Object.keys(values).length) x.values = values;
        else delete x.values;
        return x;
      }),
      'id',
    );
  }
  dropEmptyList(o, 'variantAxes');
  dropEmptyList(o, 'variants');
  for (const key of ['eligibleStaffIds', 'eligibleResourceIds']) {
    if (Array.isArray(o[key]))
      o[key] = [...new Set(o[key] as unknown[])].map(String).sort();
  }
  if (Array.isArray(o.modifierGroupIds)) {
    o.modifierGroupIds = [...new Set(o.modifierGroupIds as unknown[])];
  }
  for (const key of [
    'modifierGroupIds',
    'comboComponents',
    'eligibleStaffIds',
    'eligibleResourceIds',
  ]) {
    dropEmptyList(o, key);
  }
  return o;
}

function canonCategory(raw: unknown): Loose {
  return withDefaults(clean(raw, KNOWN_KEYS.category), {
    name: '',
    sortOrder: 0,
    isActive: true,
  });
}

function canonLibraryGroup(raw: unknown): Loose {
  const o = withDefaults(clean(raw, KNOWN_KEYS.libraryGroup), {
    sortOrder: 0,
    required: false,
    multiSelect: false,
  });
  o.options = canonOptions(o.options);
  return o;
}

function canonQuickGroup(raw: unknown): Loose {
  const o = withDefaults(clean(raw, KNOWN_KEYS.quickGroup), {
    name: '',
    sortOrder: 0,
    isActive: true,
  });
  if (Array.isArray(o.itemIds))
    o.itemIds = [...new Set(o.itemIds as unknown[])];
  dropEmptyList(o, 'itemIds');
  return o;
}

/**
 * The canonical form of a menu-like value. Top-level keys other than the
 * five sections (totals, revision, `v`, …) are compared as they are, except
 * `null` ≡ absent and `lastPublished` as an instant.
 */
export function canonicalMenu(value: unknown): Loose {
  const data = isObj(value) ? value : {};
  const out: Loose = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === null || v === undefined) continue;
    if (KNOWN_KEYS.top.has(k)) continue;
    out[k] = TIMESTAMPS.has(k) ? (toTimestamp(v) ?? v) : v;
  }
  out.categories = sortEntities(
    objects(data.categories).map(canonCategory),
    'id',
  );
  out.items = sortEntities(objects(data.items).map(canonItem), 'id');
  out.modifierGroups = sortEntities(
    objects(data.modifierGroups).map(canonLibraryGroup),
    'id',
  );
  out.groups = sortEntities(objects(data.groups).map(canonQuickGroup), 'id');
  const tabs = isObj(data.posLayout) ? objects(data.posLayout.tabs) : [];
  if (tabs.length) {
    out.posLayout = {
      tabs: sortEntities(
        tabs.map((t) =>
          withDefaults(clean(t, KNOWN_KEYS.tab), { sortOrder: 0 }),
        ),
        'id',
      ),
    };
  }
  return out;
}

/** JSON with sorted keys: equal values give equal strings. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (isObj(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export interface ValueDiff {
  path: string;
  left: unknown;
  right: unknown;
}

/**
 * Where two canonical values differ (paths like `items[<id>].price`). Arrays
 * of entities are matched by `id`, other arrays by index. At most `limit`.
 */
export function diffValues(
  left: unknown,
  right: unknown,
  limit = 50,
  path = '',
  out: ValueDiff[] = [],
): ValueDiff[] {
  if (out.length >= limit) return out;
  if (stableStringify(left) === stableStringify(right)) return out;
  if (Array.isArray(left) && Array.isArray(right)) {
    const keyed = [...(left as unknown[]), ...(right as unknown[])].every(
      (e) => isObj(e) && typeof e.id === 'string',
    );
    if (keyed) {
      const l = new Map((left as Loose[]).map((e) => [e.id as string, e]));
      const r = new Map((right as Loose[]).map((e) => [e.id as string, e]));
      for (const id of new Set([...l.keys(), ...r.keys()])) {
        diffValues(l.get(id), r.get(id), limit, `${path}[${id}]`, out);
      }
      if (out.length === 0 && left.length !== right.length) {
        out.push({
          path: `${path}.length`,
          left: left.length,
          right: right.length,
        });
      }
      return out;
    }
    const n = Math.max(left.length, right.length);
    for (let i = 0; i < n; i++)
      diffValues(left[i], right[i], limit, `${path}[${i}]`, out);
    return out;
  }
  if (isObj(left) && isObj(right)) {
    for (const k of new Set([...Object.keys(left), ...Object.keys(right)])) {
      diffValues(left[k], right[k], limit, path ? `${path}.${k}` : k, out);
    }
    return out;
  }
  out.push({ path: path || '(root)', left, right });
  return out;
}

/** The differences between two menus under the normaliser ([] = parity). */
export function menuDiff(
  left: unknown,
  right: unknown,
  limit = 50,
): ValueDiff[] {
  return diffValues(canonicalMenu(left), canonicalMenu(right), limit);
}

/**
 * The menu blob with legacy object `modifiers.removals` replaced by their
 * names (`removalNames`), so the pricing and price-book comparisons see what
 * the rows will serve. Everything else is untouched (returns the same object
 * when nothing changes).
 */
export function withCanonicalRemovals(menuData: unknown): unknown {
  if (!isObj(menuData) || !Array.isArray(menuData.items)) return menuData;
  let changed = false;
  const items = (menuData.items as unknown[]).map((item) => {
    if (!isObj(item) || !isObj(item.modifiers)) return item;
    const raw = item.modifiers.removals;
    if (!Array.isArray(raw) || raw.every((e) => typeof e === 'string'))
      return item;
    const names = removalNames(raw);
    if (!names) return item;
    changed = true;
    return { ...item, modifiers: { ...item.modifiers, removals: names } };
  });
  return changed ? { ...menuData, items } : menuData;
}
