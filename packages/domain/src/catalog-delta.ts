/**
 * RX-17 / CAT-10a (retail-erp-plan §6 Lane C, foundations plan Q11): the
 * delta catalog sync. A device that holds the menu at revision R asks
 * `GET …/menu/changes?since=R` and gets what moved since, instead of the
 * whole menu (a 20k-SKU catalog is megabytes; one price edit is a few KB):
 *
 * - `full: true`: the server can't say what changed since R (a revision the
 *   price-book retention pruned, a change that doesn't record its items such
 *   as a franchise join, R ahead of the server). Refetch `GET …/menu`.
 * - otherwise the items that changed (whole wire items, exactly as
 *   `GET …/menu` serves them at `revision`: overrides applied, role
 *   projection, R10 masking for old wire levels), the ids that left the
 *   menu (archived, hidden, every variant hidden, moved out of scope), and
 *   the small collections in full (categories, library modifier groups,
 *   quick groups, POS layout) with the head's numbers.
 *
 * {@link applyCatalogDelta} folds a delta into the held menu; the result
 * equals `GET …/menu` at `revision` (the API's e2e asserts it), with the
 * items in {@link compareMenuItems} order. Pure and browser-safe: the web
 * read layer, the pricing kit and (RX-18) the hub all apply it the same way.
 */

type Loose = Record<string, unknown>;

/** The menu shape a delta applies to (`MenuResponse` on the wire). */
export interface DeltaMenu {
  items: readonly unknown[];
  revision?: number;
}

/** The server can't give a delta from `since`: refetch the full menu. */
export interface CatalogDeltaFull {
  full: true;
  since: number;
  revision: number;
}

/** What changed in the catalog between `since` and `revision`. */
export interface CatalogDeltaChanges<I = unknown> {
  full: false;
  since: number;
  revision: number;
  menuVersion: number;
  lastPublished?: string | null;
  /** Items added or changed, whole (as `GET …/menu` serves them). */
  items: I[];
  /** Ids no longer on the menu. */
  removedItemIds: string[];
  /** The small collections, in full. */
  categories: unknown[];
  modifierGroups: unknown[];
  groups?: unknown[];
  posLayout?: unknown;
}

export type CatalogDelta<I = unknown> = CatalogDeltaFull | CatalogDeltaChanges<I>;

/**
 * Most item ids one revision records. A write changing more (an import) is
 * recorded as "unknown" and devices refetch the menu: the delta would be
 * about as large anyway.
 */
export const CATALOG_DELTA_MAX_ITEMS = 5000;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * The order a device keeps items in after applying deltas: creation time,
 * then sort order, then id (the order `GET …/menu` assembles them in; the
 * two differ only for items created in the same millisecond whose outlet
 * overrides reorder them).
 */
export function compareMenuItems(a: unknown, b: unknown): number {
  const x = (a ?? {}) as Loose;
  const y = (b ?? {}) as Loose;
  const ca = str(x.createdAt);
  const cb = str(y.createdAt);
  if (ca !== cb) return ca < cb ? -1 : 1;
  const sa = num(x.sortOrder);
  const sb = num(y.sortOrder);
  if (sa !== sb) return sa - sb;
  const ia = str(x.id);
  const ib = str(y.id);
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

/** Whether a menu-changes response is a usable delta for a menu at `held`. */
export function isApplicableDelta(delta: unknown, held: number | undefined): delta is CatalogDeltaChanges {
  if (!delta || typeof delta !== 'object') return false;
  const d = delta as Loose;
  return (
    d.full === false &&
    typeof held === 'number' &&
    d.since === held &&
    typeof d.revision === 'number' &&
    d.revision >= held &&
    Array.isArray(d.items) &&
    Array.isArray(d.removedItemIds) &&
    Array.isArray(d.categories) &&
    Array.isArray(d.modifierGroups)
  );
}

/**
 * The menu at `delta.revision`: `menu` (at `delta.since`) with the changed
 * items replaced or added, the removed ones dropped, the small collections
 * and head numbers taken from the delta, totals recounted. Returns a new
 * object; `menu` is not modified. Throws when the delta doesn't start at
 * the menu's revision (the caller refetches the full menu).
 */
export function applyCatalogDelta<M extends DeltaMenu>(menu: M, delta: CatalogDeltaChanges): M {
  if (!isApplicableDelta(delta, menu.revision)) {
    throw new Error(`catalog delta from ${String((delta as Loose)?.since)} doesn't apply to revision ${String(menu.revision)}`);
  }
  const byId = new Map<string, unknown>();
  for (const item of menu.items) byId.set(str((item as Loose)?.id), item);
  for (const id of delta.removedItemIds) byId.delete(id);
  for (const item of delta.items) byId.set(str((item as Loose).id), item);
  const items = [...byId.values()].sort(compareMenuItems);
  const out: Loose = {
    ...(menu as unknown as Loose),
    categories: delta.categories,
    items,
    modifierGroups: delta.modifierGroups,
    totalCategories: delta.categories.length,
    totalItems: items.length,
    totalModifierGroups: delta.modifierGroups.length,
    menuVersion: delta.menuVersion,
    revision: delta.revision,
  };
  if (delta.groups !== undefined) out.groups = delta.groups;
  else delete out.groups;
  if (delta.posLayout !== undefined) out.posLayout = delta.posLayout;
  else delete out.posLayout;
  if (delta.lastPublished !== undefined && delta.lastPublished !== null) out.lastPublished = delta.lastPublished;
  else delete out.lastPublished;
  return out as unknown as M;
}
