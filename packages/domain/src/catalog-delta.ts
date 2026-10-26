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
 *
 * RX-18 (CAT-10b): {@link foldMenuDelta} is the one decision both consumers
 * (client-core's `fetchPosMenuRawSince`, the hub runtime's `syncMenu`) make
 * with a held copy and a delta: unchanged, applied, or resync in full (and
 * why). A copy also records the projection it was served under
 * ({@link menuProjection}: wire level and role class), so a copy saved under
 * another one (an app update across a wire bump, a role change) is
 * refetched whole instead of keeping the old projection on unchanged items.
 */

import { appWireVersion } from './catalog-variants';
import { MENU_COMMISSION_ROLES } from './read-layer';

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
  /** RX-18: the projection the delta was served under ({@link menuProjection}). */
  projection?: string;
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
    // RX-18: an unknown change shape is refused too (the caller resyncs).
    d.items.every((i) => !!i && typeof i === 'object' && typeof (i as Loose).id === 'string') &&
    Array.isArray(d.removedItemIds) &&
    d.removedItemIds.every((id) => typeof id === 'string') &&
    Array.isArray(d.categories) &&
    Array.isArray(d.modifierGroups) &&
    (d.projection === undefined || typeof d.projection === 'string')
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
  if (delta.projection !== undefined) out.projection = delta.projection;
  return out as unknown as M;
}

/**
 * RX-18 (foundations Q10): the projection `GET …/menu` and
 * `GET …/menu/changes` served a copy under, echoed as `projection` on both.
 * Two things shape what a device holds: the wire level it declared
 * (`x-ocopus-app-version`; below the CAT-9 level, items sold by variant are
 * masked as unavailable) and whether the role reads staff commission rules
 * (`menuForRole`). A delta only carries the changed items, so it may only be
 * folded into a copy served under the same projection; otherwise the device
 * refetches the menu whole. Opaque: compare for equality only.
 */
export function menuProjection(role: string | null | undefined, appVersionHeader: unknown): string {
  const roleClass = role && MENU_COMMISSION_ROLES.includes(role) ? 'commission' : 'staff';
  return `w${appWireVersion(appVersionHeader)}.${roleClass}`;
}

/** Why a held copy is refetched whole instead of folding a delta in. */
export type MenuResyncReason =
  /** The server can't say what changed (`full: true`). */
  | 'full'
  /** The delta doesn't start at the held revision. */
  | 'gap'
  /** The copy was served under another projection (wire level or role). */
  | 'projection'
  /** Not a delta this build understands. */
  | 'shape';

export type MenuFold<M> =
  /** Nothing changed: keep the held copy (the same object). */
  | { kind: 'unchanged'; menu: M }
  /** The held copy with the delta folded in (a new object). */
  | { kind: 'applied'; menu: M }
  /** Refetch the full menu. */
  | { kind: 'resync'; reason: MenuResyncReason };

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * RX-18 (CAT-10b): what a device does with a menu-changes response for the
 * copy it holds. `unchanged` only when folding would give an equal menu (same
 * revision, no item moved, the same small collections and head numbers), so
 * the device can skip re-storing a multi-MB copy; `resync` for a `full`
 * answer, a gap, another projection or an unknown shape.
 */
export function foldMenuDelta<M extends DeltaMenu>(held: M, delta: unknown): MenuFold<M> {
  if (!delta || typeof delta !== 'object') return { kind: 'resync', reason: 'shape' };
  const d = delta as Loose;
  if (d.full === true) return { kind: 'resync', reason: 'full' };
  const h = held as unknown as Loose;
  if ((h.projection !== undefined || d.projection !== undefined) && h.projection !== d.projection) {
    return { kind: 'resync', reason: 'projection' };
  }
  if (!isApplicableDelta(delta, held.revision)) {
    const gap = d.full === false && typeof d.since === 'number' && d.since !== held.revision;
    return { kind: 'resync', reason: gap ? 'gap' : 'shape' };
  }
  if (
    delta.revision === delta.since &&
    delta.items.length === 0 &&
    delta.removedItemIds.length === 0 &&
    h.menuVersion === delta.menuVersion &&
    (h.lastPublished ?? null) === (delta.lastPublished ?? null) &&
    sameJson(h.categories, delta.categories) &&
    sameJson(h.modifierGroups, delta.modifierGroups) &&
    sameJson(h.groups, delta.groups) &&
    sameJson(h.posLayout, delta.posLayout)
  ) {
    return { kind: 'unchanged', menu: held };
  }
  return { kind: 'applied', menu: applyCatalogDelta(held, delta) };
}
