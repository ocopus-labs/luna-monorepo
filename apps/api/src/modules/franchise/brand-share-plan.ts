import { Prisma } from '@prisma/client';
import {
  assertOverrideAllowed,
  brandCopyOf,
  comboComponentIds,
  groupsHolding,
  itemCodes,
  matchesIn,
  keepPlan,
  normaliseStyleCode,
  optionRowsOf,
  planRecipeMoves,
  recipeBlockers,
  siblingIdMap,
  variantMapOf,
  type AdoptRecipeMove,
  type BrandCopy,
  type BrandPolicy,
  type ExistingOverride,
  type KeepPlan,
  type LocalMatch,
  type MatchedBy,
  type PriceAllowed,
  type RecipeRef,
} from 'src/modules/catalog';
import type {
  MenuCategory,
  MenuData,
  MenuItem,
  ModifierGroup,
} from 'src/modules/menu';

/**
 * ML-5 "Share with all locations" (VE-1): what a share or a match would do,
 * decided from rows the service read (under its locks for an apply). No
 * database here, so the preview and the apply can't disagree and the rules
 * are unit-tested on their own.
 *
 * - **Share** copies outlet items into the brand catalog (`brandCopyOf`),
 *   links each source item to its copy, and links every other writable
 *   outlet's own item that is the same product (a shared SKU / barcode, or
 *   the same style code) to it too.
 * - **Match** links outlets' own items to brand items that already exist,
 *   by the same rule.
 *
 * A link archives the local item and moves its recipes (incl. variant stock
 * links), favorites and history (alias) to the brand item; prices that
 * differ are kept with an outlet override when the brand policy allows.
 * Anything that would lose data or hide a guest-facing item refuses the
 * whole request (`blockers`), never a part of it.
 */

/** Why an outlet in the HQ scope takes no part. */
export type ShareSkipReason =
  /** A franchisee that gave HQ console access only: its catalog is its own. */
  | 'console_access'
  /** Paused or closing. */
  | 'inactive'
  /** It sells in another currency: it doesn't read the brand catalog. */
  | 'other_currency';

export type ShareBlockerCode =
  | 'no_access'
  | 'currency_mismatch'
  | 'local_item_not_found'
  | 'already_shared'
  | 'combo_item'
  | 'local_item_in_combo'
  | 'code_in_brand'
  | 'style_code_in_brand'
  | 'ambiguous_match'
  | 'match_claimed_twice'
  | 'code_held_elsewhere'
  | 'option_recipe_unmapped'
  | 'variant_unmatched'
  | 'library_option_shared'
  | 'recipe_conflict'
  | 'option_map_invalid';

export interface ShareBlocker {
  code: ShareBlockerCode;
  message: string;
  businessId?: string;
  itemId?: string;
  details?: Record<string, unknown>;
}

/** One outlet of the HQ scope, with its own catalog read. */
export interface ShareOutlet {
  businessId: string;
  name: string;
  /** Null = HQ may link its items; else why it takes no part. */
  skip: ShareSkipReason | null;
  /** Its own live catalog (never the brand's). */
  menu: MenuData;
  /** Own item ids already adopted into the brand (archived, with an alias). */
  aliased: ReadonlySet<string>;
  /** H1: its overrides of brand targets, by `kind:id`. */
  overrides: ReadonlyMap<string, ExistingOverride>;
  /** H2: open orders (not completed / cancelled / refunded) per own item id. */
  openOrders: ReadonlyMap<string, number>;
}

export interface ShareWorld {
  /** The brand catalog id; null when the brand has none yet. */
  brandCatalogId: string | null;
  currency: string;
  policy: BrandPolicy;
  /** The live brand catalog. */
  brand: MenuData;
  /** Every outlet of the caller's HQ scope, in business-id order. */
  outlets: readonly ShareOutlet[];
}

export interface ShareExclusion {
  businessId: string;
  itemId: string;
}

/** A local item to link to a brand item (before its recipes are read). */
export interface PlannedLink {
  businessId: string;
  local: MenuItem;
  target: MenuItem;
  by: MatchedBy;
  codes: string[];
  /**
   * Local option / variant / library option / group id → the brand's
   * (source: exact; siblings by code, values and names). Stored on the
   * alias, so open and offline orders citing the local item still resolve.
   */
  optionMap: Record<string, string>;
  /** The local item's library modifier groups (its own outlet's). */
  localGroups: ModifierGroup[];
  /** Target variants no local variant maps to (new at this outlet). */
  variantsAdded: number;
  /** Prices, availability, GST / MRP and dropped options at the outlet. */
  keep: KeepPlan;
  /** Quick groups the local item leaves. */
  groupsLeft: string[];
  /** H2: open orders with a line of the local item. */
  openOrders: number;
}

/** A library option recipe of the outlet copied to the brand option (H3). */
export interface LibraryRecipeCopy {
  recipeId: string;
  toOptionId: string;
}

export interface PlannedLinkWithRecipes extends PlannedLink {
  recipes: AdoptRecipeMove[];
  libraryRecipes: LibraryRecipeCopy[];
  /** L-c: add-ons whose brand add-on already has its own recipe here (kept). */
  libraryRecipesKept: string[];
}

export interface ShareDecision {
  /** Brand items to create (share only), with what they need. */
  copies: Array<BrandCopy & { sourceItemId: string }>;
  links: PlannedLink[];
  blockers: ShareBlocker[];
}

/** The brand categories / library groups / items a share adds, in order. */
export function brandAdditions(copies: ShareDecision['copies']): {
  categories: MenuCategory[];
  groups: ModifierGroup[];
  items: MenuItem[];
} {
  return {
    categories: copies.flatMap((c) =>
      c.createdCategory ? [c.createdCategory] : [],
    ),
    groups: copies.flatMap((c) => c.createdGroups),
    items: copies.map((c) => c.item),
  };
}

// ── Shared rules ────────────────────────────────────────────────────────

const MRP_OK = (price: string, mrp: string | null) =>
  !mrp || new Prisma.Decimal(mrp).lte(0) || new Prisma.Decimal(price).lte(mrp);

/** Whether the policy lets an outlet keep its own price (and under the MRP). */
export function priceAllowedBy(policy: BrandPolicy): PriceAllowed {
  return (brandPrice, price, mrp) => {
    if (!MRP_OK(price, mrp)) return false;
    try {
      assertOverrideAllowed(policy, brandPrice, { price });
      return true;
    } catch {
      return false;
    }
  };
}

const excluded = (ex: readonly ShareExclusion[], b: string, id: string) =>
  ex.some((e) => e.businessId === b && e.itemId === id);

/** A local item that can't be linked at all (combos), as a blocker. */
function linkRefusal(
  outlet: ShareOutlet,
  local: MenuItem,
): ShareBlocker | null {
  if (local.isCombo) {
    return {
      code: 'combo_item',
      message: `"${local.name}" at ${outlet.name} is a combo. Combos stay with each outlet.`,
      businessId: outlet.businessId,
      itemId: local.id,
    };
  }
  if (comboComponentIds(outlet.menu).has(local.id)) {
    return {
      code: 'local_item_in_combo',
      message: `"${local.name}" at ${outlet.name} is part of a combo there. Take it out of the combo first.`,
      businessId: outlet.businessId,
      itemId: local.id,
    };
  }
  return null;
}

/** The library groups of `item` in `menu`. */
const groupsOf = (item: MenuItem, groups: readonly ModifierGroup[]) =>
  (item.modifierGroupIds ?? []).flatMap((id) => {
    const g = groups.find((x) => x.id === id);
    return g ? [g] : [];
  });

/** What a link is planned against: the brand menu (incl. this request's copies) and the policy. */
interface LinkContext {
  policy: BrandPolicy;
  brandGroups: readonly ModifierGroup[];
  /** The source's exact id map (a share's own item); absent for siblings. */
  sourceMap?: Record<string, string>;
}

/** A link of `match` (found at `outlet`) to `target`. */
function plannedLink(
  link: {
    outlet: ShareOutlet;
    match: Omit<LocalMatch, 'by'> & { by: MatchedBy };
  },
  target: MenuItem,
  ctx: LinkContext,
): PlannedLink {
  const local = link.match.item;
  const localGroups = groupsOf(local, link.outlet.menu.modifierGroups);
  const targetGroups = groupsOf(target, ctx.brandGroups);
  const optionMap =
    ctx.sourceMap ?? siblingIdMap(local, localGroups, target, targetGroups);
  const keep = keepPlan({
    local,
    localGroups,
    target,
    targetGroups,
    idMap: optionMap,
    existing: link.outlet.overrides,
    allowed: priceAllowedBy(ctx.policy),
  });
  return {
    businessId: link.outlet.businessId,
    local,
    target,
    by: link.match.by,
    codes: link.match.codes,
    optionMap,
    localGroups,
    variantsAdded: ctx.sourceMap ? 0 : variantMapOf(local, target).added.length,
    keep,
    groupsLeft: groupsHolding(link.outlet.menu, local.id),
    openOrders: link.outlet.openOrders.get(local.id) ?? 0,
  };
}

const heldMessage = (m: LocalMatch, outlet: ShareOutlet, why: string) =>
  `"${m.item.name}" at ${outlet.name} has the same code (${m.codes.join(', ')}). ${why}, so it would clash with the brand item.`;

/**
 * Finds, for each target, the one local item per outlet that is the same
 * product, and collects what refuses the request. `codesMustBeFree` (a
 * share): an excluded or untouchable item sharing a code would clash with
 * the brand item, so it is a blocker; a style-only match just stays.
 */
class Planner {
  readonly blockers: ShareBlocker[] = [];
  /** `business \0 local item` → the target it is linked to. */
  readonly claimed = new Map<string, string>();

  constructor(
    private readonly world: ShareWorld,
    private readonly opts: {
      ex: readonly ShareExclusion[];
      codesMustBeFree: boolean;
      /** The brand menu links are planned against (a share's copies included). */
      brand: MenuData;
    },
  ) {}

  private isOut(outlet: ShareOutlet, m: LocalMatch): boolean {
    return excluded(this.opts.ex, outlet.businessId, m.item.id);
  }

  private held(outlet: ShareOutlet, found: readonly LocalMatch[], why: string) {
    if (!this.opts.codesMustBeFree) return;
    for (const m of found.filter((f) => f.by === 'code')) {
      this.blockers.push({
        code: 'code_held_elsewhere',
        message: heldMessage(m, outlet, why),
        businessId: outlet.businessId,
        itemId: m.item.id,
        details: { codes: m.codes },
      });
    }
  }

  private claim(outlet: ShareOutlet, m: LocalMatch, target: MenuItem): boolean {
    const key = `${outlet.businessId}\u0000${m.item.id}`;
    const other = this.claimed.get(key);
    if (other !== undefined && other !== target.id) {
      this.blockers.push({
        code: 'match_claimed_twice',
        message: `"${m.item.name}" at ${outlet.name} matches more than one item. Leave it out, or share those items one at a time.`,
        businessId: outlet.businessId,
        itemId: m.item.id,
      });
      return false;
    }
    this.claimed.set(key, target.id);
    return true;
  }

  /** The one local item of `outlet` to link to `target`, or null. */
  pick(outlet: ShareOutlet, target: MenuItem): LocalMatch | null {
    const found = matchesIn(outlet.menu, target);
    if (outlet.skip) {
      this.held(outlet, found, 'HQ can’t change that outlet’s items');
      return null;
    }
    this.held(
      outlet,
      found.filter((m) => this.isOut(outlet, m)),
      'You left it out',
    );
    const usable = found.filter((m) => !this.isOut(outlet, m));
    if (usable.length > 1) {
      this.blockers.push({
        code: 'ambiguous_match',
        message: `${usable.length} items at ${outlet.name} look like "${target.name}" (${usable.map((m) => m.item.name).join(', ')}). Leave out all but one.`,
        businessId: outlet.businessId,
        details: { itemIds: usable.map((m) => m.item.id) },
      });
      return null;
    }
    const m = usable[0];
    return m && this.claim(outlet, m, target) ? m : null;
  }

  /** Link `target` in every outlet but `except`. */
  siblings(target: MenuItem, except: string | null): PlannedLink[] {
    const out: PlannedLink[] = [];
    for (const outlet of this.world.outlets) {
      if (outlet.businessId === except || outlet.skip === 'other_currency') {
        continue;
      }
      const m = this.pick(outlet, target);
      const refusal = m && linkRefusal(outlet, m.item);
      if (refusal) this.blockers.push(refusal);
      else if (m) {
        out.push(
          plannedLink({ outlet, match: m }, target, {
            policy: this.world.policy,
            brandGroups: this.opts.brand.modifierGroups,
          }),
        );
      }
    }
    return out;
  }
}

// ── Share ───────────────────────────────────────────────────────────────

export interface ShareRequest {
  businessId: string;
  itemIds: readonly string[];
  exclude?: readonly ShareExclusion[];
}

function brandCodeOwners(items: readonly MenuItem[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const i of items) for (const c of itemCodes(i)) out.set(c, i.name);
  return out;
}

function missingRefusal(source: ShareOutlet, id: string): ShareBlocker {
  return source.aliased.has(id)
    ? {
        code: 'already_shared',
        message: 'That item is already shared with all locations.',
        businessId: source.businessId,
        itemId: id,
      }
    : {
        code: 'local_item_not_found',
        message: `That item isn't one of ${source.name}'s own items.`,
        businessId: source.businessId,
        itemId: id,
      };
}

/** A brand item already holding `x`'s codes or style code, as a blocker. */
function brandClash(
  source: ShareOutlet,
  x: MenuItem,
  brand: MenuData,
): ShareBlocker | null {
  const owners = brandCodeOwners(brand.items);
  const taken = [...itemCodes(x)].filter((c) => owners.has(c));
  if (taken.length) {
    return {
      code: 'code_in_brand',
      message: `The brand item "${owners.get(taken[0])}" already has ${taken.join(', ')}. Link "${x.name}" to it with "Match outlet items" instead.`,
      businessId: source.businessId,
      itemId: x.id,
      details: { codes: taken },
    };
  }
  const style = normaliseStyleCode(x.styleCode);
  const styled =
    style && brand.items.find((i) => normaliseStyleCode(i.styleCode) === style);
  if (!styled) return null;
  return {
    code: 'style_code_in_brand',
    message: `Style code "${x.styleCode?.trim()}" is already used by the brand item "${styled.name}". Link to it with "Match outlet items", or give one of them a new style code.`,
    businessId: source.businessId,
    itemId: x.id,
    details: { styleCode: x.styleCode },
  };
}

function sourceGate(
  source: ShareOutlet | undefined,
  businessId: string,
): ShareBlocker | null {
  if (source && !source.skip) return null;
  const currency = source?.skip === 'other_currency';
  return {
    code: currency ? 'currency_mismatch' : 'no_access',
    message: currency
      ? 'This outlet sells in another currency than the brand catalogue.'
      : "HQ can't share this outlet's items.",
    businessId,
  };
}

/** What refuses sharing item `id` of `source` (before any copy is made). */
function itemRefusal(
  source: ShareOutlet,
  id: string,
  brand: MenuData,
): ShareBlocker | null {
  const x = source.menu.items.find((i) => i.id === id);
  if (!x) return missingRefusal(source, id);
  return linkRefusal(source, x) ?? brandClash(source, x, brand);
}

interface ShareRun {
  world: ShareWorld;
  source: ShareOutlet;
  planner: Planner;
  /** The brand as it will be: earlier copies of this request count too. */
  brand: MenuData;
  make: { newId: () => string; now: string };
}

/** Copy `x` into the (working) brand catalog and plan every link to it. */
function shareOne(run: ShareRun, x: MenuItem) {
  const { source, brand, planner } = run;
  const copy = brandCopyOf(x, { source: source.menu, brand, ...run.make });
  if (copy.createdCategory) brand.categories.push(copy.createdCategory);
  brand.modifierGroups.push(...copy.createdGroups);
  brand.items.push(copy.item);
  planner.claimed.set(`${source.businessId}\u0000${x.id}`, copy.item.id);
  const links = [
    plannedLink(
      { outlet: source, match: { item: x, by: 'source', codes: [] } },
      copy.item,
      {
        policy: run.world.policy,
        brandGroups: brand.modifierGroups,
        sourceMap: copy.idMap,
      },
    ),
    ...planner.siblings(copy.item, source.businessId),
  ];
  return { copy: { ...copy, sourceItemId: x.id }, links };
}

/**
 * What sharing the source outlet's `itemIds` does: one brand copy each, the
 * source item linked to it exactly, and every other writable outlet's same
 * product linked to it. `newId`/`now` make the copies (the apply re-plans
 * under its locks, so the ids it writes are its own).
 */
export function decideShare(
  world: ShareWorld,
  req: ShareRequest,
  make: { newId: () => string; now: string },
): ShareDecision {
  const source = world.outlets.find((o) => o.businessId === req.businessId);
  const gate = sourceGate(source, req.businessId);
  if (gate || !source) {
    return { copies: [], links: [], blockers: gate ? [gate] : [] };
  }
  const brand: MenuData = {
    categories: [...world.brand.categories],
    items: [...world.brand.items],
    modifierGroups: [...world.brand.modifierGroups],
  };
  const run: ShareRun = {
    world,
    source,
    planner: new Planner(world, {
      ex: req.exclude ?? [],
      codesMustBeFree: true,
      brand,
    }),
    brand,
    make,
  };
  const out: ShareDecision = { copies: [], links: [], blockers: [] };
  for (const id of [...new Set(req.itemIds)]) {
    const refusal = itemRefusal(source, id, run.brand);
    if (refusal) {
      run.planner.blockers.push(refusal);
      continue;
    }
    const x = source.menu.items.find((i) => i.id === id);
    if (!x) continue;
    const one = shareOne(run, x);
    out.copies.push(one.copy);
    out.links.push(...one.links);
  }
  return { ...out, blockers: run.planner.blockers };
}

// ── Match ───────────────────────────────────────────────────────────────

export interface MatchRequest {
  businessIds?: readonly string[];
  exclude?: readonly ShareExclusion[];
}

/**
 * Link outlets' own items to the brand items that already exist (same SKU /
 * barcode, or the same style code). Outlets outside `businessIds` (when
 * given) take no part. A code an excluded item keeps is already beside the
 * brand item today (it joined before), so it is no blocker here.
 */
export function decideMatch(
  world: ShareWorld,
  req: MatchRequest,
): ShareDecision {
  const only = req.businessIds?.length ? new Set(req.businessIds) : null;
  const scoped: ShareWorld = {
    ...world,
    outlets: world.outlets.filter((o) => !only || only.has(o.businessId)),
  };
  const planner = new Planner(scoped, {
    ex: req.exclude ?? [],
    codesMustBeFree: false,
    brand: world.brand,
  });
  const links = world.brand.items.flatMap((t) => planner.siblings(t, null));
  return { copies: [], links, blockers: planner.blockers };
}

// ── Recipes ─────────────────────────────────────────────────────────────

/**
 * Each link's recipe moves from the outlet's recipes of the local and the
 * target item (`recipes`, already filtered by business). A local variant
 * with a stock link and no counterpart is `option_recipe_unmapped` (its
 * stock would be lost); one the target already has is `recipe_conflict`.
 */
export function withRecipes(
  links: readonly PlannedLink[],
  recipesOf: (businessId: string) => readonly RecipeRef[],
  outletName: (businessId: string) => string,
): { links: PlannedLinkWithRecipes[]; blockers: ShareBlocker[] } {
  const blockers: ShareBlocker[] = [];
  const out: PlannedLinkWithRecipes[] = [];
  // One copy per brand option and outlet, however many links share a group.
  const copied = new Map<string, string>();
  for (const l of links) {
    const recipes = recipesOf(l.businessId);
    const said = (code: ShareBlockerCode, message: string, details?: object) =>
      blockers.push({
        code,
        message: `"${l.local.name}" at ${outletName(l.businessId)}: ${message}`,
        businessId: l.businessId,
        itemId: l.local.id,
        ...(details && { details: details as Record<string, unknown> }),
      });
    const planned = itemRecipeMoves(l, recipes);
    for (const b of itemRecipeBlockers(l, planned)) {
      said(b.code, b.message, b.details);
    }
    const library = libraryRecipeCopies(l, recipes, copied);
    if (library.unmapped.length) {
      said(
        'option_recipe_unmapped',
        'Some add-ons of its modifier groups have stock recipes but no match on the brand item. Add them to the brand item’s group, or remove those recipes first.',
        { options: library.unmapped },
      );
    }
    if (library.conflicts.length) {
      said(
        'library_option_shared',
        'Two of its add-ons with different stock recipes match one brand add-on. Merge them first, or leave this item out.',
        { options: library.conflicts },
      );
    }
    out.push({
      ...l,
      recipes: planned.moves,
      libraryRecipes: library.copies,
      libraryRecipesKept: library.kept,
    });
  }
  return { links: out, blockers: [...blockers, ...overrideConflicts(links)] };
}

function itemRecipeMoves(l: PlannedLink, recipes: readonly RecipeRef[]) {
  const ids = new Set([l.local.id, l.target.id]);
  return planRecipeMoves({
    recipes: recipes.filter(
      (r) => r.menuItemId !== null && ids.has(r.menuItemId),
    ),
    localItemId: l.local.id,
    brandItemId: l.target.id,
    xOptions: optionRowsOf(l.local),
    yOptions: optionRowsOf(l.target),
    optionMap: l.optionMap,
  });
}

/**
 * The recipe blockers of a link; a size with stock and no brand counterpart
 * is `variant_unmatched` (its stock link would be lost), named by label.
 */
function itemRecipeBlockers(
  l: PlannedLink,
  planned: ReturnType<typeof planRecipeMoves>,
): Array<{ code: ShareBlockerCode; message: string; details?: object }> {
  const variants = new Set((l.local.variants ?? []).map((v) => v.id));
  const sizes = planned.unmapped.filter((u) => variants.has(u.optionId));
  const rest = {
    ...planned,
    unmapped: planned.unmapped.filter((u) => !variants.has(u.optionId)),
  };
  const out: Array<{
    code: ShareBlockerCode;
    message: string;
    details?: object;
  }> = recipeBlockers(rest).map((b) => ({
    code: b.code as ShareBlockerCode,
    message: b.message,
    details: b.details,
  }));
  if (sizes.length) {
    const labels = l.keep.variantsDropped.map((v) => v.label);
    out.push({
      code: 'variant_unmatched',
      message: `sizes ${labels.join(', ')} have stock but the brand item has no such size. Add them to the brand item first, or leave this item out.`,
      details: { variants: sizes.map((u) => u.optionId), labels },
    });
  }
  return out;
}

/**
 * H3: the outlet's stock recipes of the local item's library options
 * (`menu_item_id` NULL, keyed by option id) copied to the brand options they
 * map to (the outlet's own group stays, so they are copied, not moved).
 * Review L-c: a brand option that already has a recipe at the outlet keeps
 * it and is reported (`kept`); two different local recipes for one brand
 * option are a conflict (`conflicts`), never a silent pick; an option with a
 * recipe and no brand counterpart is reported (`unmapped`).
 */
function libraryRecipeCopies(
  l: PlannedLink,
  recipes: readonly RecipeRef[],
  copied: Map<string, string>,
): {
  copies: LibraryRecipeCopy[];
  unmapped: string[];
  kept: string[];
  conflicts: string[];
} {
  const byOption = new Map(
    recipes.flatMap((r) =>
      r.menuItemId === null && r.optionId ? [[r.optionId, r] as const] : [],
    ),
  );
  const out = {
    copies: [] as LibraryRecipeCopy[],
    unmapped: [] as string[],
    kept: [] as string[],
    conflicts: [] as string[],
  };
  for (const o of l.localGroups.flatMap((g) => g.options)) {
    const r = byOption.get(o.id);
    const to = l.optionMap[o.id];
    if (!r) continue;
    if (!to) out.unmapped.push(o.name);
    else if (byOption.has(to)) out.kept.push(o.name);
    else
      placeCopy(
        out,
        { key: `${l.businessId}\u0000${to}`, r, to, name: o.name },
        copied,
      );
  }
  return out;
}

/** One copy per brand option and outlet; a different second recipe conflicts. */
function placeCopy(
  out: { copies: LibraryRecipeCopy[]; conflicts: string[] },
  c: { key: string; r: RecipeRef; to: string; name: string },
  copied: Map<string, string>,
): void {
  const had = copied.get(c.key);
  if (had === undefined) {
    copied.set(c.key, c.r.id);
    out.copies.push({ recipeId: c.r.id, toOptionId: c.to });
  } else if (had !== c.r.id) {
    out.conflicts.push(c.name);
  }
}

/**
 * Review N1: two links of one plan that want different override states for
 * the same brand target at one outlet (the last write would win).
 */
export function overrideConflicts(
  links: readonly PlannedLink[],
): ShareBlocker[] {
  const seen = new Map<string, string>();
  const out: ShareBlocker[] = [];
  for (const l of links) {
    for (const o of l.keep.overrides) {
      const key = `${l.businessId}\u0000${o.targetKind}\u0000${o.targetId}`;
      const want = JSON.stringify([o.price, o.isAvailable]);
      const had = seen.get(key);
      if (had !== undefined && had !== want) {
        out.push({
          code: 'library_option_shared',
          message: `Two items at this outlet want different prices for the same brand ${o.targetKind}. Share them one at a time, or leave one out.`,
          businessId: l.businessId,
          itemId: l.local.id,
          details: { targetKind: o.targetKind, targetId: o.targetId },
        });
      }
      seen.set(key, want);
    }
  }
  return out;
}
