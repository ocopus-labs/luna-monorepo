import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { variantLabel } from '@ocopus/domain';
import type {
  DroppedVariant,
  KeepOverride,
  LibraryChange,
} from 'src/modules/catalog';
import type {
  PlannedLinkWithRecipes,
  ShareBlocker,
  ShareDecision,
  ShareWorld,
} from './brand-share-plan';

/**
 * ML-5: what a share or match preview (and an apply's result) says: the
 * brand items made, every link with what it does at its outlet, the
 * outlets, the blockers, whole-plan counts (review H4: the list stops at
 * 500 links, the counts never do) and the plan's fingerprint the apply must
 * send back (`planHash`).
 */

/** Links a preview lists (the summary counts every link). */
export const PREVIEW_ROWS = 500;

export interface ShareItemView {
  sourceItemId: string;
  /** Provisional in a preview (minted again on apply). */
  brandItemId: string;
  name: string;
  categoryName: string;
  newCategory: boolean;
  variants: number;
  styleCode: string | null;
  codes: string[];
  /** M2: what it sells at where nothing is linked (the source's price). */
  price: string;
  /** M2: false when the source item was hidden (it stays hidden). */
  available: boolean;
  /** M2 / L-a: the GST it sells under where nothing is linked. */
  taxCode: string | null;
  taxCategory: string | null;
  /** Decimal string; null = the outlet's default rate. */
  taxRate: string | null;
  /** Decimal string; null = no MRP. */
  mrp: string | null;
  /** R3-2: what each size sells at where nothing is linked. */
  sizePrices: SharePriceView[];
  /** R3-2: the copy's own options (size, spice, add-ons) and their prices. */
  optionPrices: SharePriceView[];
}

export interface SharePriceView {
  label: string;
  /** Decimal string. */
  price: string;
}

export interface ShareLinkView {
  businessId: string;
  outletName: string;
  localItemId: string;
  localName: string;
  brandItemId: string;
  brandItemName: string;
  matchedBy: 'source' | 'code' | 'style';
  codes: string[];
  priceBefore: string;
  priceAfter: string;
  priceKept: boolean;
  priceRefused: boolean;
  taxChanges: boolean;
  mrpChanges: boolean;
  /** N3: GST / HSN (`code|category|rate`) and MRP before → after. */
  taxBefore: string;
  taxAfter: string;
  mrpBefore: string | null;
  mrpAfter: string | null;
  /** Options (sizes, add-ons…) whose own price the outlet keeps. */
  optionsKept: number;
  /** N1: shared-group add-ons that sell at the outlet unlike before (never overridden). */
  libraryChanges: LibraryChange[];
  /** L-c: add-ons whose brand add-on already had its own stock recipe here. */
  libraryRecipesKept: string[];
  optionsDropped: string[];
  recipesMoved: number;
  libraryRecipesCopied: number;
  variantsAdded: number;
  variantsDropped: number;
  droppedVariants: DroppedVariant[];
  groupsLeft: string[];
  groupsDropped: string[];
  groupsAdded: string[];
  /** Open orders with a line of the outlet's item (they still deduct). */
  openOrders: number;
}

export type ShareOutletStatus = 'linked' | 'new_item' | 'unchanged' | 'skipped';

export interface ShareOutletView {
  businessId: string;
  name: string;
  /**
   * `linked`: items of it are linked; `new_item` (share): nothing matched
   * there, so the brand items go on sale there as new items; `unchanged`
   * (match): nothing to link; `skipped`: see `reason`.
   */
  status: ShareOutletStatus;
  reason: string | null;
  links: number;
}

export interface ShareSummary {
  links: number;
  outlets: number;
  priceKept: number;
  priceRefused: number;
  taxChanges: number;
  mrpChanges: number;
  optionsDropped: number;
  /** N1: shared-group add-ons whose price or availability changes. */
  libraryChanges: number;
  variantsDropped: number;
  openOrders: number;
  /** Share: outlets where the brand items go on sale as new items. */
  newAt: number;
}

export interface ShareView {
  ok: boolean;
  brandCatalog: { exists: boolean; currency: string };
  items: ShareItemView[];
  links: ShareLinkView[];
  /** Every link (`links` lists at most 500). */
  totalLinks: number;
  summary: ShareSummary;
  outlets: ShareOutletView[];
  blockers: ShareBlocker[];
  /** Match: links left for the next call (0 when done). */
  remaining: number;
  /**
   * The plan's fingerprint (links, items, blockers): an apply must send the
   * preview's back; a plan that changed meanwhile is 409
   * `CATALOG_SHARE_PLAN_CHANGED`. After a match batch: the fingerprint of
   * what is left.
   */
  planHash: string;
}

export interface Planned {
  world: ShareWorld;
  decision: ShareDecision;
  links: PlannedLinkWithRecipes[];
  blockers: ShareBlocker[];
}

export function linkView(
  l: PlannedLinkWithRecipes,
  outletName: string,
): ShareLinkView {
  const k = l.keep;
  return {
    businessId: l.businessId,
    outletName,
    localItemId: l.local.id,
    localName: l.local.name,
    brandItemId: l.target.id,
    brandItemName: l.target.name,
    matchedBy: l.by,
    codes: l.codes,
    priceBefore: k.before,
    priceAfter: k.after,
    priceKept: k.overrides.some(
      (o) => o.targetKind === 'item' && o.price !== null,
    ),
    priceRefused: k.refused,
    taxChanges: k.taxChanges,
    mrpChanges: k.mrpChanges,
    taxBefore: k.tax.before,
    taxAfter: k.tax.after,
    mrpBefore: k.mrp.before,
    mrpAfter: k.mrp.after,
    optionsKept: k.optionsKept,
    libraryChanges: k.libraryChanges,
    libraryRecipesKept: l.libraryRecipesKept,
    optionsDropped: k.optionsDropped,
    recipesMoved: l.recipes.length,
    libraryRecipesCopied: l.libraryRecipes.length,
    variantsAdded: l.variantsAdded,
    variantsDropped: k.variantsDropped.length,
    droppedVariants: k.variantsDropped,
    groupsLeft: l.groupsLeft,
    groupsDropped: k.groupsDropped,
    groupsAdded: k.groupsAdded,
    openOrders: l.openOrders,
  };
}

function itemViews(p: Planned): ShareItemView[] {
  const categories = new Map(
    [
      ...p.world.brand.categories,
      ...p.decision.copies.flatMap((c) =>
        c.createdCategory ? [c.createdCategory] : [],
      ),
    ].map((c) => [c.id, c.name]),
  );
  return p.decision.copies.map((c) => ({
    sourceItemId: c.sourceItemId,
    brandItemId: c.item.id,
    name: c.item.name,
    categoryName: categories.get(c.categoryId) ?? '',
    newCategory: c.createdCategory !== null,
    variants: c.item.variants?.length ?? 0,
    styleCode: c.item.styleCode ?? null,
    codes: [
      c.item.sku,
      c.item.barcode,
      ...(c.item.variants ?? []).flatMap((v) => [v.sku, v.barcode]),
    ].filter((x): x is string => !!x),
    price: new Prisma.Decimal(c.item.price ?? 0).toString(),
    available: c.item.isAvailable !== false,
    taxCode: c.item.taxCode ?? null,
    taxCategory: c.item.taxCategory ?? null,
    taxRate: c.item.customTaxRate == null ? null : String(c.item.customTaxRate),
    mrp: c.item.mrp ? String(c.item.mrp) : null,
    sizePrices: sizePricesOf(c.item),
    optionPrices: optionPricesOf(c.item),
  }));
}

type CopiedItem = Planned['decision']['copies'][number]['item'];

function sizePricesOf(item: CopiedItem): SharePriceView[] {
  return (item.variants ?? []).map((v) => ({
    label: variantLabel(
      { variantAxes: item.variantAxes ?? [] },
      { id: v.id, values: v.values },
    ),
    price: new Prisma.Decimal(v.price ?? item.price ?? 0).toString(),
  }));
}

function optionPricesOf(item: CopiedItem): SharePriceView[] {
  const m = item.modifiers;
  return [
    ...(m?.sizes ?? []),
    ...(m?.spiceLevels ?? []),
    ...(m?.addOns ?? []),
  ].map((o) => ({
    label: o.name,
    price: new Prisma.Decimal(o.price ?? 0).toString(),
  }));
}

function summaryOf(
  links: readonly ShareLinkView[],
  outlets: readonly ShareOutletView[],
): ShareSummary {
  const n = (f: (l: ShareLinkView) => boolean | number) =>
    links.reduce((s, l) => s + Number(f(l)), 0);
  return {
    links: links.length,
    outlets: outlets.filter((o) => o.status === 'linked').length,
    priceKept: n((l) => l.priceKept),
    priceRefused: n((l) => l.priceRefused),
    taxChanges: n((l) => l.taxChanges),
    mrpChanges: n((l) => l.mrpChanges),
    optionsDropped: n((l) => l.optionsDropped.length),
    libraryChanges: n((l) => l.libraryChanges.length),
    variantsDropped: n((l) => l.variantsDropped),
    openOrders: n((l) => l.openOrders),
    newAt: outlets.filter((o) => o.status === 'new_item').length,
  };
}

/**
 * The fingerprint of a plan: its links (a share's new brand items named by
 * their source item, since their ids are minted again), items and blockers.
 */
export function planHashOf(
  p: Pick<ShareView, 'items' | 'blockers'> & {
    links: HashedLink[];
    /** A share's freshly minted ids → `new:<the local id they copy>`. */
    minted?: ReadonlyMap<string, string>;
  },
): string {
  const ref = (id: string) => p.minted?.get(id) ?? id;
  const canonical = JSON.stringify({
    items: p.items.map((i) => ({ ...i, brandItemId: undefined })),
    links: p.links.map(({ view, overrides }) => {
      const { brandItemId, openOrders, libraryChanges, ...rest } = view;
      return {
        ...rest,
        target: ref(brandItemId),
        // R2-1: a copied group's option ids are minted again each plan.
        libraryChanges: libraryChanges.map((c) => ({
          ...c,
          optionId: ref(c.optionId),
        })),
        // N2: busy outlets' order counts move all day; only whether any.
        openOrders: openOrders > 0,
        // N3: the override values written, not just "kept".
        overrides: overrides.map((o) => [
          o.targetKind,
          ref(o.targetId),
          o.price,
          o.isAvailable,
        ]),
      };
    }),
    blockers: p.blockers.map((b) => [b.code, b.businessId, b.itemId]),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** A link as its fingerprint sees it: what it says and what it writes. */
export interface HashedLink {
  view: ShareLinkView;
  overrides: readonly KeepOverride[];
}

function outletViews(p: Planned, share: boolean): ShareOutletView[] {
  const count = new Map<string, number>();
  for (const l of p.links) {
    count.set(l.businessId, (count.get(l.businessId) ?? 0) + 1);
  }
  const idle: ShareOutletStatus = share ? 'new_item' : 'unchanged';
  return p.world.outlets.map((o) => ({
    businessId: o.businessId,
    name: o.name,
    status: o.skip ? 'skipped' : count.get(o.businessId) ? 'linked' : idle,
    reason: o.skip,
    links: count.get(o.businessId) ?? 0,
  }));
}

/** The review / result of a plan; `rest` = the links still to write (match). */
export function present(
  p: Planned,
  opts: { share: boolean; rest?: readonly PlannedLinkWithRecipes[] },
): ShareView {
  const names = new Map(p.world.outlets.map((o) => [o.businessId, o.name]));
  const views = p.links.map((l) => linkView(l, names.get(l.businessId) ?? ''));
  const items = itemViews(p);
  const outlets = outletViews(p, opts.share);
  const hashed = (l: PlannedLinkWithRecipes): HashedLink => ({
    view: linkView(l, names.get(l.businessId) ?? ''),
    overrides: l.keep.overrides,
  });
  const pending = (opts.rest ?? p.links).map(hashed);
  return {
    ok: p.blockers.length === 0,
    brandCatalog: {
      exists: p.world.brandCatalogId !== null,
      currency: p.world.currency,
    },
    items,
    links: views.slice(0, PREVIEW_ROWS),
    totalLinks: views.length,
    summary: summaryOf(views, outlets),
    outlets,
    blockers: p.blockers,
    remaining: opts.rest?.length ?? 0,
    planHash: planHashOf({
      items,
      links: pending,
      blockers: p.blockers,
      minted: mintedRefs(p),
    }),
  };
}

/**
 * The ids a share actually mints (its item, sizes, inline options, copied
 * groups and their options), as `new:<the local id they copy>`. A reused
 * brand group or option keeps its own id (review R2-6).
 */
function mintedRefs(p: Planned): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of p.decision.copies) {
    const minted = new Set<string>([
      c.item.id,
      ...(c.item.variants ?? []).map((v) => v.id),
      ...(['sizes', 'spiceLevels', 'addOns'] as const).flatMap((k) =>
        (c.item.modifiers?.[k] ?? []).map((o) => o.id),
      ),
      ...c.createdGroups.flatMap((g) => [g.id, ...g.options.map((o) => o.id)]),
    ]);
    for (const [local, id] of Object.entries(c.idMap)) {
      if (minted.has(id)) out.set(id, `new:${local}`);
    }
  }
  return out;
}

export function emptyView(): ShareView {
  const view = {
    ok: true,
    brandCatalog: { exists: false, currency: '' },
    items: [],
    links: [],
    totalLinks: 0,
    summary: summaryOf([], []),
    outlets: [],
    blockers: [],
    remaining: 0,
  };
  return { ...view, planHash: planHashOf({ ...view, links: [] }) };
}
