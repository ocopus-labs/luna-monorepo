import { Prisma } from '@prisma/client';
import type {
  MenuCategory,
  MenuData,
  MenuItem,
  MenuItemModifier,
  MenuItemModifiers,
  ModifierGroup,
} from 'src/modules/menu';
import { variantKey, type OptionRow } from './catalog-adopt';
import { normaliseStyleCode } from './catalog-style-code';

/**
 * ML-5 "Share with all locations" (VE-1): the pure half of sharing an
 * outlet's own items with the brand catalog and linking the outlets' look-
 * alikes. No database here: the service reads the rows (under its locks for
 * an apply) and this decides what the brand gets and what each outlet links.
 *
 * - `brandCopyOf`: a brand item copied from a local one with new ids (item,
 *   inline options, variants), its category matched by name or copied, its
 *   library modifier groups matched (same name, covering options) or copied.
 *   Outlet-only fields (staff/resource eligibility, legacy ingredients, food
 *   cost) never go up. `idMap` maps every local option / variant id to its
 *   copy, so the source's recipes move exactly.
 * - `matchesIn`: an outlet's own live items that share a code (item or
 *   variant SKU / barcode, case-insensitive) or the style code with a target;
 *   never a name-only lookalike.
 * - `variantMapOf`: local variant → target variant by SKU, barcode, values.
 * - `priceKeep`: the overrides that keep what an outlet's guests pay today.
 */

/** A code key as the catalogs compare them across scopes (case-insensitive). */
export const codeKey = (code: string): string => code.trim().toLowerCase();

/** Every SKU / barcode of an item and its variants, as `codeKey`s. */
export function itemCodes(item: MenuItem): Set<string> {
  const out = new Set<string>();
  const add = (c?: string | null) => {
    if (c && c.trim()) out.add(codeKey(c));
  };
  add(item.sku);
  add(item.barcode);
  for (const v of item.variants ?? []) {
    add(v.sku);
    add(v.barcode);
  }
  return out;
}

/** How a local item was found for a target. */
export type MatchedBy = 'source' | 'code' | 'style';

export interface LocalMatch {
  item: MenuItem;
  by: Exclude<MatchedBy, 'source'>;
  /** The shared codes (empty for a style-code match). */
  codes: string[];
}

/**
 * The live own items of `menu` that are the same product as `target`: one
 * that shares a code, else one with the same (non-empty) style code. Items
 * in `skip` (already linked, the source item itself) are left out.
 */
export function matchesIn(
  menu: Pick<MenuData, 'items'>,
  target: MenuItem,
  skip: ReadonlySet<string> = new Set(),
): LocalMatch[] {
  const codes = itemCodes(target);
  const style = normaliseStyleCode(target.styleCode);
  const out: LocalMatch[] = [];
  for (const item of menu.items) {
    if (skip.has(item.id)) continue;
    const shared = [...itemCodes(item)].filter((c) => codes.has(c));
    if (shared.length) {
      out.push({ item, by: 'code', codes: shared });
    } else if (style && normaliseStyleCode(item.styleCode) === style) {
      out.push({ item, by: 'style', codes: [] });
    }
  }
  return out;
}

/** The option rows `planRecipeMoves` maps over, read from a wire item. */
export function optionRowsOf(item: MenuItem): OptionRow[] {
  const mods: MenuItemModifiers = item.modifiers ?? {};
  const rows: OptionRow[] = [];
  for (const slot of ['sizes', 'spiceLevels', 'addOns'] as const) {
    for (const o of mods[slot] ?? []) {
      rows.push({ slot, id: o.id, name: o.name });
    }
  }
  for (const v of item.variants ?? []) {
    rows.push({ slot: 'variant', id: v.id, name: variantKey(v.values) });
  }
  return rows;
}

export interface VariantMap {
  /** Local variant id → target variant id. */
  map: Record<string, string>;
  /** Local variants with no counterpart on the target. */
  unmatched: string[];
  /** Target variants no local variant maps to (new at this outlet). */
  added: string[];
}

/**
 * Each local variant's counterpart on the target: same SKU, else same
 * barcode, else the same axis values; each target variant taken once.
 */
export function variantMapOf(local: MenuItem, target: MenuItem): VariantMap {
  const free = [...(target.variants ?? [])];
  const map: Record<string, string> = {};
  const unmatched: string[] = [];
  const take = (pred: (v: (typeof free)[number]) => boolean) => {
    const i = free.findIndex(pred);
    return i < 0 ? undefined : free.splice(i, 1)[0];
  };
  const same = (a?: string | null, b?: string | null) =>
    !!a && !!b && codeKey(a) === codeKey(b);
  for (const v of local.variants ?? []) {
    const key = variantKey(v.values);
    const hit =
      take((t) => same(t.sku, v.sku)) ??
      take((t) => same(t.barcode, v.barcode)) ??
      take((t) => key !== '' && variantKey(t.values) === key);
    if (hit) map[v.id] = hit.id;
    else unmatched.push(v.id);
  }
  return { map, unmatched, added: free.map((v) => v.id) };
}

// ── The brand copy ─────────────────────────────────────────────────────────

const normName = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

export interface BrandCopy {
  item: MenuItem;
  /** The brand category it goes in: an existing one, or `created`. */
  categoryId: string;
  createdCategory: MenuCategory | null;
  /** Library groups copied to the brand for it. */
  createdGroups: ModifierGroup[];
  /** Local option / variant / library group id → its brand id. */
  idMap: Record<string, string>;
}

export interface CopyContext {
  /** The source outlet's own menu (its categories and library groups). */
  source: Pick<MenuData, 'categories' | 'modifierGroups'>;
  /** The brand menu so far (copies made in this request included). */
  brand: Pick<MenuData, 'categories' | 'items' | 'modifierGroups'>;
  newId: () => string;
  now: string;
}

/** Fields that belong to the outlet, never to a brand row. */
const OUTLET_ONLY = [
  'eligibleStaffIds',
  'eligibleResourceIds',
  'ingredients',
  'foodCost',
  'version',
] as const;

function copyOptions(
  list: MenuItemModifier[] | undefined,
  ctx: CopyContext,
  idMap: Record<string, string>,
): MenuItemModifier[] | undefined {
  if (!list) return undefined;
  return list.map((o) => {
    const id = ctx.newId();
    idMap[o.id] = id;
    return { ...structuredClone(o), id };
  });
}

/** A local category's optional fields a brand copy keeps. */
function categoryExtras(
  local: MenuCategory | undefined,
): Partial<MenuCategory> {
  if (!local) return {};
  const out: Partial<MenuCategory> = {};
  if (local.description) out.description = local.description;
  if (local.translations)
    out.translations = structuredClone(local.translations);
  if (local.image) out.image = local.image;
  if (local.requiresKitchen !== undefined) {
    out.requiresKitchen = local.requiresKitchen;
  }
  return out;
}

function brandCategoryFor(
  categoryId: string,
  ctx: CopyContext,
): { id: string; created: MenuCategory | null } {
  const local = ctx.source.categories.find((c) => c.id === categoryId);
  const name = local?.name ?? 'General';
  const same = ctx.brand.categories.find(
    (c) => normName(c.name) === normName(name),
  );
  if (same) return { id: same.id, created: null };
  const created: MenuCategory = {
    id: ctx.newId(),
    name,
    ...categoryExtras(local),
    sortOrder:
      ctx.brand.categories.reduce((m, c) => Math.max(m, c.sortOrder), 0) + 1,
    isActive: true,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  return { id: created.id, created };
}

/** `local`'s option of the same name in `g` at the same price, if any. */
const samePriced = (g: ModifierGroup, o: ModifierGroup['options'][number]) =>
  g.options.find(
    (b) =>
      normName(b.name) === normName(o.name) &&
      new Prisma.Decimal(b.price ?? 0).equals(new Prisma.Decimal(o.price ?? 0)),
  );

/**
 * A brand library group that already offers every option of `local` at the
 * same price (review C2: a reused group must never reprice the source).
 */
function coveringGroup(
  local: ModifierGroup,
  brand: readonly ModifierGroup[],
): ModifierGroup | undefined {
  return brand.find(
    (g) =>
      normName(g.name) === normName(local.name) &&
      local.options.every((o) => !!samePriced(g, o)),
  );
}

/** A copy of local group `local` for the brand (new ids, mapped in `idMap`). */
function copyGroup(
  local: ModifierGroup,
  ctx: CopyContext & { pool: readonly ModifierGroup[] },
  idMap: Record<string, string>,
): ModifierGroup {
  const copy: ModifierGroup = {
    ...structuredClone(local),
    id: ctx.newId(),
    options: local.options.map((o) => {
      const optionId = ctx.newId();
      idMap[o.id] = optionId;
      return { ...structuredClone(o), id: optionId };
    }),
    sortOrder: ctx.pool.reduce((m, g) => Math.max(m, g.sortOrder), 0) + 1,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  delete copy.version;
  idMap[local.id] = copy.id;
  return copy;
}

/** H3: a reused brand group's options by the local option ids (recipes move by them). */
function mapReused(
  local: ModifierGroup,
  reuse: ModifierGroup,
  idMap: Record<string, string>,
): void {
  idMap[local.id] = reuse.id;
  for (const o of local.options) {
    const same = samePriced(reuse, o);
    if (same) idMap[o.id] = same.id;
  }
}

function brandGroupsFor(
  ids: readonly string[] | undefined,
  ctx: CopyContext,
  idMap: Record<string, string>,
): { ids: string[]; created: ModifierGroup[] } {
  const created: ModifierGroup[] = [];
  const out: string[] = [];
  const locals = (ids ?? []).flatMap((id) =>
    ctx.source.modifierGroups.filter((g) => g.id === id),
  );
  for (const local of locals) {
    const pool = [...ctx.brand.modifierGroups, ...created];
    const reuse = coveringGroup(local, pool);
    if (reuse) mapReused(local, reuse, idMap);
    else created.push(copyGroup(local, { ...ctx, pool }, idMap));
    out.push(idMap[local.id]);
  }
  return { ids: out, created };
}

/**
 * The brand item made from local item `x` (new ids throughout), and the
 * category / library groups it needs. Prices, MRP, HSN, GST, codes, style
 * code, translations, options and variants are carried as they are.
 */
export function brandCopyOf(x: MenuItem, ctx: CopyContext): BrandCopy {
  const idMap: Record<string, string> = {};
  const item = structuredClone(x) as MenuItem & Record<string, unknown>;
  for (const k of OUTLET_ONLY) delete item[k];
  item.id = ctx.newId();
  idMap[x.id] = item.id;
  const category = brandCategoryFor(x.categoryId, ctx);
  item.categoryId = category.id;
  // M2: hidden at the source = hidden on the brand row (each outlet may
  // show it with its own availability override).
  item.isAvailable = x.isAvailable !== false;
  item.isCombo = false;
  delete item.comboComponents;
  item.sortOrder =
    ctx.brand.items
      .filter((i) => i.categoryId === category.id)
      .reduce((m, i) => Math.max(m, i.sortOrder), 0) + 1;
  item.createdAt = ctx.now;
  item.updatedAt = ctx.now;
  if (x.modifiers) {
    item.modifiers = {
      ...structuredClone(x.modifiers),
      sizes: copyOptions(x.modifiers.sizes, ctx, idMap),
      spiceLevels: copyOptions(x.modifiers.spiceLevels, ctx, idMap),
      addOns: copyOptions(x.modifiers.addOns, ctx, idMap),
    };
    for (const k of ['sizes', 'spiceLevels', 'addOns'] as const) {
      if (item.modifiers[k] === undefined) delete item.modifiers[k];
    }
  }
  const groups = brandGroupsFor(x.modifierGroupIds, ctx, idMap);
  if (x.modifierGroupIds) item.modifierGroupIds = groups.ids;
  if (x.variants) {
    item.variants = x.variants.map((v) => {
      const id = ctx.newId();
      idMap[v.id] = id;
      const copy = { ...structuredClone(v), id, isAvailable: undefined };
      delete copy.version;
      delete copy.isAvailable;
      return copy;
    });
  }
  return {
    item,
    categoryId: category.id,
    createdCategory: category.created,
    createdGroups: groups.created,
    idMap,
  };
}

/** The local items of `menu` that are part of a live combo there. */
export function comboComponentIds(menu: Pick<MenuData, 'items'>): Set<string> {
  const out = new Set<string>();
  for (const i of menu.items) {
    if (!i.isCombo) continue;
    for (const c of i.comboComponents ?? []) out.add(c.menuItemId);
  }
  return out;
}

/** The quick groups of `menu` that hold `itemId`, by name. */
export function groupsHolding(
  menu: Pick<MenuData, 'groups'>,
  itemId: string,
): string[] {
  return (menu.groups ?? [])
    .filter((g) => g.itemIds?.includes(itemId))
    .map((g) => g.name);
}
