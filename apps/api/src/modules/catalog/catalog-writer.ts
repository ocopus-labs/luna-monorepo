import { stableStringify } from './catalog-normalise';
import {
  emptyRowDiff,
  TABLE_ORDER,
  TABLES,
  type RowDiff,
  type RowKey,
  type TableSpec,
} from './catalog-rows.store';
import {
  isPlaceholderCategory,
  placeholderCategory,
  type CategoryRow,
  type ItemRow,
  type RowSet,
} from './catalog-shape';

/**
 * CAT-3 (foundations plan §3.5): the pure half of a catalog write. Given the
 * rows the writer read under the head-row lock (`before`, with versions) and
 * the rows the edited menu explodes to (`after`, no versions), work out the
 * row-level change and the rows as they will be once it is applied (with
 * their new versions), so the compat JSON and the price book come from the
 * same rows the database holds.
 *
 * Rows are never hard-deleted where something still points at them (§9 Q8):
 * - an item that leaves the menu is **archived** (`archived_at`), keeping its
 *   id, so combo components, history and recipes still resolve it (pricing
 *   treats an archived item as not found, as it did a removed one); its
 *   option lists, extensions, codes and links go;
 * - a category that leaves the menu but still holds archived items becomes a
 *   hidden placeholder (never on the wire) instead of breaking their FK.
 */

type Row = Record<string, unknown>;

/** Per table: the getters of its key columns, in key order (built once). */
const KEY_GETTERS = new Map<RowKey, Array<(row: Row) => unknown>>();

function keyGetters(key: RowKey): Array<(row: Row) => unknown> {
  let getters = KEY_GETTERS.get(key);
  if (!getters) {
    const spec = TABLES[key] as unknown as TableSpec<Row>;
    getters = spec.key.map((k) => {
      // `scope_key` is derived from the catalog's owner when written; the
      // row's own value is the local key, which is what the read-back has.
      if (k === 'scope_key') return (row: Row) => row.scopeKey;
      const c = spec.cols.find((x) => x.name === k);
      return (row: Row) => c.get(row);
    });
    KEY_GETTERS.set(key, getters);
  }
  return getters;
}

/** The primary key of a row of `key` (its database key columns, in order). */
function keyOf(key: RowKey, row: Row): string {
  return keyGetters(key)
    .map((get) => {
      const v = get(row);
      return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
    })
    .join('\u0000');
}

/**
 * The keys compared of a row: no version, no absent keys. An item's inline
 * option list (`owner_item_id` set) takes its timestamps from the item when
 * exploded, but they are never on the wire: an item edit must not rewrite
 * its option lists just because `updatedAt` moved.
 */
function contentKeys(key: RowKey, row: Row): string[] {
  const inline = key === 'optionGroups' && row.ownerItemId !== undefined;
  return Object.keys(row).filter(
    (k) =>
      row[k] !== undefined &&
      k !== 'version' &&
      !(inline && (k === 'createdAt' || k === 'updatedAt')),
  );
}

/**
 * Same row content, exactly as comparing `stableStringify` of both rows
 * (without the keys `contentKeys` drops) would decide, without building
 * the strings for the common case (flat rows of strings and numbers).
 */
export function sameContent(key: RowKey, a: Row, b: Row): boolean {
  const ka = contentKeys(key, a);
  const kb = new Set(contentKeys(key, b));
  if (ka.length !== kb.size) return false;
  for (const k of ka) {
    if (!kb.has(k)) return false;
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (stableStringify(x) !== stableStringify(y)) return false;
  }
  return true;
}

/**
 * Carry rows that must survive the edit even though the exploded menu no
 * longer has them (archived items, placeholder categories), see above.
 */
function withCarriedRows(before: RowSet, after: RowSet, now: string): RowSet {
  const next: RowSet = { ...after, items: [...after.items] };
  const afterItems = new Map(next.items.map((i, k) => [i.id, k]));
  for (const b of before.items) {
    const at = afterItems.get(b.id);
    const a = at === undefined ? undefined : next.items[at];
    // Live in the edited menu: the edit wins.
    if (a && a.archivedAt === undefined) continue;
    // Gone from the menu, or only an archived placeholder (a combo or quick
    // group still names it): keep the stored row, archived.
    const kept: ItemRow = { ...b, archivedAt: b.archivedAt ?? now };
    if (at === undefined) next.items.push(kept);
    else next.items[at] = kept;
  }

  const categoryIds = new Set(next.categories.map((c) => c.id));
  const needed = new Set(next.items.map((i) => i.categoryId));
  const beforeCategories = new Map(before.categories.map((c) => [c.id, c]));
  const carried: CategoryRow[] = [];
  for (const id of needed) {
    if (categoryIds.has(id)) continue;
    const b = beforeCategories.get(id);
    const placeholder = placeholderCategory(
      next.items.find((i) => i.categoryId === id)?.catalogId ?? '',
      id,
    );
    carried.push(
      b && isPlaceholderCategory(b)
        ? b
        : { ...placeholder, ...(b && { version: b.version }) },
    );
  }
  if (carried.length) next.categories = [...next.categories, ...carried];
  return next;
}

export interface PlannedWrite {
  /** What to write, per table. */
  diff: RowDiff;
  /** The rows after the write, with the versions the database will hold. */
  rows: RowSet;
  /** Rows written (inserted + updated + upserted + deleted). */
  changes: number;
}

/**
 * Plan a write from `before` (read under the lock, with versions) to
 * `after` (the edited menu, exploded). Pure. A versioned row that changes is
 * an UPDATE at its read version (the statement checks it again); a new one
 * an INSERT at version 1; unversioned rows upsert by key; rows that are gone
 * are deleted (items: archived instead, see above).
 */
export function planRowWrite(
  before: RowSet,
  after: RowSet,
  now: string,
): PlannedWrite {
  const target = withCarriedRows(before, after, now);
  const diff = emptyRowDiff();
  const rows: RowSet = { ...target };
  let changes = 0;
  for (const key of TABLE_ORDER) {
    const spec = TABLES[key] as unknown as TableSpec<Row>;
    const was = new Map(
      (before[key] as unknown as Row[]).map((r) => [keyOf(key, r), r] as const),
    );
    const out: Row[] = [];
    const d = diff[key] as unknown as {
      insert: Row[];
      update: { row: Row; version: number }[];
      upsert: Row[];
      delete: Row[];
    };
    const seen = new Set<string>();
    for (const a of target[key] as unknown as Row[]) {
      const k = keyOf(key, a);
      seen.add(k);
      const b = was.get(k);
      if (!b) {
        d.insert.push(a);
        out.push(spec.versioned ? { ...a, version: 1 } : a);
        changes++;
        continue;
      }
      if (sameContent(key, a, b)) {
        // Unchanged: the stored row stays as it is (incl. its timestamps).
        out.push(spec.versioned ? { ...b } : b);
        continue;
      }
      changes++;
      if (spec.versioned) {
        const version = Number(b.version ?? 1);
        d.update.push({ row: a, version });
        out.push({ ...a, version: version + 1 });
      } else {
        d.upsert.push(a);
        out.push(a);
      }
    }
    for (const [k, b] of was) {
      if (seen.has(k)) continue;
      d.delete.push(b);
      changes++;
    }
    (rows as unknown as Record<RowKey, Row[]>)[key] = out;
  }
  return { diff, rows, changes };
}
