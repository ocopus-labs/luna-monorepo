import { Prisma } from '@prisma/client';
import {
  assertOverrideAllowed,
  brandCopyOf,
  comboComponentIds,
  groupsHolding,
  itemCodes,
  matchesIn,
  normaliseStyleCode,
  optionRowsOf,
  planRecipeMoves,
  priceKeep,
  recipeBlockers,
  variantMapOf,
  type AdoptRecipeMove,
  type BrandCopy,
  type BrandPolicy,
  type KeepOverride,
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
  /** Local option / variant id → target id (source: exact; else by code / values). */
  optionMap: Record<string, string>;
  /** Target variants no local variant maps to (new at this outlet). */
  variantsAdded: number;
  /** Local variants with no counterpart (dropped; refused if they had stock). */
  variantsDropped: string[];
  overrides: KeepOverride[];
  price: { before: string; after: string; kept: boolean; refused: boolean };
  taxChanges: boolean;
  groupsLeft: string[];
}

export interface PlannedLinkWithRecipes extends PlannedLink {
  recipes: AdoptRecipeMove[];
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

class Blockers {
  readonly list: ShareBlocker[] = [];
  add(b: ShareBlocker) {
    this.list.push(b);
  }
}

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

function plannedLink(
  outlet: ShareOutlet,
  match: { item: MenuItem; by: MatchedBy; codes: string[] },
  target: MenuItem,
  policy: BrandPolicy,
  sourceMap?: Record<string, string>,
): PlannedLink {
  const local = match.item;
  const vm = sourceMap
    ? {
        map: sourceMap,
        unmatched: [],
        added: [],
      }
    : variantMapOf(local, target);
  const keep = priceKeep(local, target, vm.map, priceAllowedBy(policy));
  return {
    businessId: outlet.businessId,
    local,
    target,
    by: match.by,
    codes: match.codes,
    optionMap: vm.map,
    variantsAdded: vm.added.length,
    variantsDropped: vm.unmatched,
    overrides: keep.overrides,
    price: {
      before: keep.before,
      after: keep.after,
      kept: keep.overrides.some((o) => o.price !== undefined),
      refused: keep.refused,
    },
    taxChanges: keep.taxChanges,
    groupsLeft: groupsHolding(outlet.menu, local.id),
  };
}

/**
 * The one local item of `outlet` to link to `target`, or a blocker. An
 * excluded or untouchable item that shares a code would clash with the
 * brand item (its code is the brand's now), so it refuses the request when
 * `codesMustBeFree` (a share); a style-only match just stays as it is.
 */
function pickMatch(
  outlet: ShareOutlet,
  target: MenuItem,
  ex: readonly ShareExclusion[],
  claimed: Map<string, string>,
  codesMustBeFree: boolean,
  blockers: Blockers,
): LocalMatch | null {
  const found = matchesIn(outlet.menu, target);
  const clash = (m: LocalMatch) => codesMustBeFree && m.by === 'code';
  if (
    outlet.skip ||
    found.every((m) => excluded(ex, outlet.businessId, m.item.id))
  ) {
    for (const m of found.filter(clash)) {
      blockers.add({
        code: 'code_held_elsewhere',
        message: `"${m.item.name}" at ${outlet.name} has the same code (${m.codes.join(', ')}). ${outlet.skip ? 'HQ can’t change that outlet’s items' : 'You left it out'}, so it would clash with the brand item.`,
        businessId: outlet.businessId,
        itemId: m.item.id,
        details: { codes: m.codes },
      });
    }
    return null;
  }
  const usable = found.filter(
    (m) => !excluded(ex, outlet.businessId, m.item.id),
  );
  for (const m of found.filter(
    (f) => clash(f) && excluded(ex, outlet.businessId, f.item.id),
  )) {
    blockers.add({
      code: 'code_held_elsewhere',
      message: `"${m.item.name}" at ${outlet.name} has the same code (${m.codes.join(', ')}). You left it out, so it would clash with the brand item.`,
      businessId: outlet.businessId,
      itemId: m.item.id,
      details: { codes: m.codes },
    });
  }
  if (usable.length > 1) {
    blockers.add({
      code: 'ambiguous_match',
      message: `${usable.length} items at ${outlet.name} look like "${target.name}" (${usable.map((m) => m.item.name).join(', ')}). Leave out all but one.`,
      businessId: outlet.businessId,
      details: { itemIds: usable.map((m) => m.item.id) },
    });
    return null;
  }
  const m = usable[0];
  const key = `${outlet.businessId}\u0000${m.item.id}`;
  const other = claimed.get(key);
  if (other !== undefined && other !== target.id) {
    blockers.add({
      code: 'match_claimed_twice',
      message: `"${m.item.name}" at ${outlet.name} matches more than one item. Leave it out, or share those items one at a time.`,
      businessId: outlet.businessId,
      itemId: m.item.id,
    });
    return null;
  }
  claimed.set(key, target.id);
  return m;
}

/** Link `target` in every outlet but `except`; returns the links. */
function siblingLinks(
  world: ShareWorld,
  target: MenuItem,
  except: string | null,
  ex: readonly ShareExclusion[],
  claimed: Map<string, string>,
  codesMustBeFree: boolean,
  blockers: Blockers,
): PlannedLink[] {
  const out: PlannedLink[] = [];
  for (const outlet of world.outlets) {
    if (outlet.businessId === except || outlet.skip === 'other_currency') {
      continue;
    }
    const m = pickMatch(outlet, target, ex, claimed, codesMustBeFree, blockers);
    if (!m) continue;
    const refusal = linkRefusal(outlet, m.item);
    if (refusal) {
      blockers.add(refusal);
      continue;
    }
    out.push(plannedLink(outlet, m, target, world.policy));
  }
  return out;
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

/** Why the source item can't be copied (before any copy is made). */
function sourceRefusal(
  source: ShareOutlet,
  x: MenuItem | undefined,
  id: string,
  brand: MenuData,
): ShareBlocker | null {
  if (!x) {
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
  const combo = linkRefusal(source, x);
  if (combo) return combo;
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
  if (styled) {
    return {
      code: 'style_code_in_brand',
      message: `Style code "${x.styleCode?.trim()}" is already used by the brand item "${styled.name}". Link to it with "Match outlet items", or give one of them a new style code.`,
      businessId: source.businessId,
      itemId: x.id,
      details: { styleCode: x.styleCode },
    };
  }
  return null;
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
  const blockers = new Blockers();
  const source = world.outlets.find((o) => o.businessId === req.businessId);
  if (!source || source.skip) {
    blockers.add({
      code:
        source?.skip === 'other_currency' ? 'currency_mismatch' : 'no_access',
      message:
        source?.skip === 'other_currency'
          ? 'This outlet sells in another currency than the brand catalogue.'
          : "HQ can't share this outlet's items.",
      businessId: req.businessId,
    });
    return { copies: [], links: [], blockers: blockers.list };
  }
  const ex = req.exclude ?? [];
  // The brand as it will be: earlier copies of this request count too.
  const brand: MenuData = {
    categories: [...world.brand.categories],
    items: [...world.brand.items],
    modifierGroups: [...world.brand.modifierGroups],
  };
  const claimed = new Map<string, string>();
  const copies: ShareDecision['copies'] = [];
  const links: PlannedLink[] = [];
  for (const id of [...new Set(req.itemIds)]) {
    const x = source.menu.items.find((i) => i.id === id);
    const refusal = sourceRefusal(source, x, id, brand);
    if (refusal || !x) {
      if (refusal) blockers.add(refusal);
      continue;
    }
    const copy = brandCopyOf(x, {
      source: source.menu,
      brand,
      newId: make.newId,
      now: make.now,
    });
    copies.push({ ...copy, sourceItemId: x.id });
    if (copy.createdCategory) brand.categories.push(copy.createdCategory);
    brand.modifierGroups.push(...copy.createdGroups);
    brand.items.push(copy.item);
    claimed.set(`${source.businessId}\u0000${x.id}`, copy.item.id);
    links.push(
      plannedLink(
        source,
        { item: x, by: 'source', codes: [] },
        copy.item,
        world.policy,
        copy.idMap,
      ),
      ...siblingLinks(
        world,
        copy.item,
        source.businessId,
        ex,
        claimed,
        true,
        blockers,
      ),
    );
  }
  return { copies, links, blockers: blockers.list };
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
  const blockers = new Blockers();
  const only = req.businessIds?.length ? new Set(req.businessIds) : null;
  const scoped: ShareWorld = {
    ...world,
    outlets: world.outlets.filter((o) => !only || only.has(o.businessId)),
  };
  const claimed = new Map<string, string>();
  const links: PlannedLink[] = [];
  for (const target of world.brand.items) {
    links.push(
      ...siblingLinks(
        scoped,
        target,
        null,
        req.exclude ?? [],
        claimed,
        false,
        blockers,
      ),
    );
  }
  return { copies: [], links, blockers: blockers.list };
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
  for (const l of links) {
    const ids = new Set([l.local.id, l.target.id]);
    const planned = planRecipeMoves({
      recipes: recipesOf(l.businessId).filter(
        (r) => r.menuItemId !== null && ids.has(r.menuItemId),
      ),
      localItemId: l.local.id,
      brandItemId: l.target.id,
      xOptions: optionRowsOf(l.local),
      yOptions: optionRowsOf(l.target),
      optionMap: l.optionMap,
    });
    for (const b of recipeBlockers(planned)) {
      blockers.push({
        code: b.code as ShareBlockerCode,
        message: `"${l.local.name}" at ${outletName(l.businessId)}: ${b.message}`,
        businessId: l.businessId,
        itemId: l.local.id,
        ...(b.details && { details: b.details }),
      });
    }
    out.push({ ...l, recipes: planned.moves });
  }
  return { links: out, blockers };
}
