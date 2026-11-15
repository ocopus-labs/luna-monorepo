import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import type { DroppedVariant } from 'src/modules/catalog';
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
  /** Options (sizes, add-ons…) whose own price the outlet keeps. */
  optionsKept: number;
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
    optionsKept: k.optionsKept,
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
  p: Pick<ShareView, 'items' | 'blockers'> & { links: ShareLinkView[] },
): string {
  const source = new Map(p.items.map((i) => [i.brandItemId, i.sourceItemId]));
  const ref = (id: string) => (source.has(id) ? `new:${source.get(id)}` : id);
  const canonical = JSON.stringify({
    items: p.items.map((i) => ({ ...i, brandItemId: undefined })),
    links: p.links.map(({ brandItemId, ...rest }) => ({
      ...rest,
      target: ref(brandItemId),
    })),
    blockers: p.blockers.map((b) => [b.code, b.businessId, b.itemId]),
  });
  return createHash('sha256').update(canonical).digest('hex');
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
  const pending = opts.rest
    ? opts.rest.map((l) => linkView(l, names.get(l.businessId) ?? ''))
    : views;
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
    planHash: planHashOf({ items, links: pending, blockers: p.blockers }),
  };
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
  return { ...view, planHash: planHashOf(view) };
}
