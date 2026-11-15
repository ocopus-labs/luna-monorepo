import { Prisma } from '@prisma/client';
import { variantLabel } from '@ocopus/domain';
import type {
  MenuItem,
  MenuItemModifier,
  ModifierGroup,
} from 'src/modules/menu';
import { mapOption } from './catalog-adopt';
import { optionRowsOf, variantMapOf } from './catalog-share';

/**
 * ML-5 (review C1, C2, H1, M3): what linking an outlet's own item to a brand
 * item does to what that outlet charges and shows, and the outlet overrides
 * that keep it as it is today. Pure.
 *
 * Every price the outlet's guests pay is compared with what the till would
 * charge after the link (`assembleMenu` applies item, variant and option
 * overrides; a variant without its own price sells at the item's effective
 * price, override included):
 *
 * - the item, each variant (its effective price after the item override),
 *   each inline option (sizes, spice levels, add-ons) and each library
 *   option of the item's modifier groups;
 * - a price that differs gets an override keeping it when the brand policy
 *   allows (`allowed`), else it moves to the brand's and is `refused`;
 * - availability: a hidden local item / variant / option stays hidden, an
 *   available one is shown even where the brand row or an old override
 *   says otherwise;
 * - an override the outlet already has on the brand target (an old price,
 *   `hidden`, `isAvailable=false`) is replaced by the full wanted state.
 *
 * Reported for the review: GST / HSN and MRP differences (no override can
 * keep those), options and variants the brand item doesn't have (dropped),
 * and modifier groups the item leaves or gains.
 */

export type OverrideKind = 'item' | 'variant' | 'option';

/** An override as stored (the outlet's on a brand target). */
export interface ExistingOverride {
  price: string | null;
  isAvailable: boolean | null;
  hidden: boolean;
}

/** The full state an override is written to (null clears a field). */
export interface KeepOverride {
  targetKind: OverrideKind;
  targetId: string;
  price: string | null;
  isAvailable: boolean | null;
  hidden: false;
}

/** May the outlet keep `price` for a brand target priced `brandPrice`? */
export type PriceAllowed = (
  brandPrice: string,
  price: string,
  mrp: string | null,
) => boolean;

/** A shared add-on that sells at the outlet unlike the local one did (N1). */
export interface LibraryChange {
  /** The brand option id (several links may name the same one). */
  optionId: string;
  name: string;
  /** Decimal strings: the local price and what the outlet charges after. */
  before: string;
  after: string;
  /** The local add-on was hidden, the brand one shows (or the reverse). */
  availabilityChanges: boolean;
}

export interface DroppedVariant {
  label: string;
  price: string;
}

export interface KeepPlan {
  overrides: KeepOverride[];
  /** The item's price at the outlet before and after (decimal strings). */
  before: string;
  after: string;
  /** Some price the policy won't let the outlet keep moves to the brand's. */
  refused: boolean;
  /** Inline options (sizes, spice levels, add-ons) whose own price is kept. */
  optionsKept: number;
  /**
   * Review N1: add-ons of shared modifier groups whose price or availability
   * at the outlet differs. Never overridden (an override of a library option
   * reaches every brand item using the group there): they sell as the brand
   * group does at the outlet, and the review says so.
   */
  libraryChanges: LibraryChange[];
  taxChanges: boolean;
  mrpChanges: boolean;
  /** GST / HSN (`code|category|rate`) and MRP, before → after (N3). */
  tax: { before: string; after: string };
  mrp: { before: string | null; after: string | null };
  /** The outlet's options the brand item doesn't offer (by name). */
  optionsDropped: string[];
  /** The outlet's sizes the brand item doesn't have. */
  variantsDropped: DroppedVariant[];
  /** Library modifier groups the item leaves / gains at the outlet. */
  groupsDropped: string[];
  groupsAdded: string[];
}

export interface KeepInput {
  local: MenuItem;
  /** The local item's library modifier groups (the outlet's own). */
  localGroups: readonly ModifierGroup[];
  target: MenuItem;
  /** The brand item's library modifier groups. */
  targetGroups: readonly ModifierGroup[];
  /** Local option / variant / library option / group id → brand id. */
  idMap: Readonly<Record<string, string>>;
  /** The outlet's overrides of brand targets, by `kind:id`. */
  existing: ReadonlyMap<string, ExistingOverride>;
  allowed: PriceAllowed;
}

const dec = (n: number | string | undefined | null) =>
  new Prisma.Decimal(n ?? 0);
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const NONE: ExistingOverride = {
  price: null,
  isAvailable: null,
  hidden: false,
};

/** One brand target compared with what the outlet sells as it. */
interface Compare {
  kind: OverrideKind;
  id: string;
  /** What the outlet charges today. */
  local: Prisma.Decimal;
  /** What the till charges after the link without a price override. */
  brand: Prisma.Decimal;
  /** The brand row's own price (the band / lock is checked against it). */
  brandRow: Prisma.Decimal;
  mrp: string | null;
  localAvailable: boolean;
  brandAvailable: boolean;
}

interface Acc {
  input: KeepInput;
  overrides: KeepOverride[];
  refused: boolean;
}

/** The price an override must keep (null = none), and whether the policy allows it. */
function wantedPrice(acc: Acc, c: Compare): string | null {
  if (c.local.equals(c.brand)) return null;
  const ok = acc.input.allowed(
    c.brandRow.toString(),
    c.local.toString(),
    c.mrp,
  );
  if (!ok) acc.refused = true;
  return ok ? c.local.toString() : null;
}

const samePrice = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : dec(a).equals(dec(b));

/** Whether the stored override differs from the wanted state. */
const differs = (was: ExistingOverride, want: KeepOverride) =>
  was.hidden ||
  was.isAvailable !== want.isAvailable ||
  !samePrice(was.price, want.price);

/** The wanted override of one target; returns the price it will charge. */
function keep(acc: Acc, c: Compare): Prisma.Decimal {
  const want: KeepOverride = {
    targetKind: c.kind,
    targetId: c.id,
    price: wantedPrice(acc, c),
    isAvailable:
      c.localAvailable === c.brandAvailable ? null : c.localAvailable,
    hidden: false,
  };
  const was = acc.input.existing.get(`${c.kind}:${c.id}`) ?? NONE;
  if (differs(was, want)) acc.overrides.push(want);
  return want.price !== null ? c.local : c.brand;
}

const mrpText = (...m: Array<number | undefined>) => {
  const v = m.find((x) => !!x);
  return v ? String(v) : null;
};

function keepVariants(acc: Acc, itemAfter: Prisma.Decimal): void {
  const { local, target, idMap } = acc.input;
  for (const lv of local.variants ?? []) {
    const tv = target.variants?.find((v) => v.id === idMap[lv.id]);
    if (!tv) continue;
    keep(acc, {
      kind: 'variant',
      id: tv.id,
      local: dec(lv.price ?? local.price),
      // C1: a variant without its own price sells at the item's effective price.
      brand: tv.price !== undefined ? dec(tv.price) : itemAfter,
      brandRow: dec(tv.price ?? target.price),
      mrp: mrpText(tv.mrp, target.mrp),
      localAvailable: lv.isAvailable !== false,
      brandAvailable: tv.isAvailable !== false,
    });
  }
}

function keepOption(
  acc: Acc,
  o: MenuItemModifier,
  to: MenuItemModifier | undefined,
): boolean {
  if (!to) return false;
  const priced = keep(acc, {
    kind: 'option',
    id: to.id,
    local: dec(o.price),
    brand: dec(to.price),
    brandRow: dec(to.price),
    mrp: null,
    localAvailable: o.isAvailable !== false,
    brandAvailable: to.isAvailable !== false,
  });
  return !dec(to.price).equals(priced);
}

type OptionPair = [MenuItemModifier, MenuItemModifier | undefined];

const pairOf =
  (
    idMap: Readonly<Record<string, string>>,
    theirs: readonly MenuItemModifier[],
  ) =>
  (o: MenuItemModifier): OptionPair => [
    o,
    theirs.find((t) => t.id === idMap[o.id]),
  ];

/** Each local inline option with its brand counterpart (undefined = none). */
function inlinePairs(input: KeepInput): OptionPair[] {
  const { local, target, idMap } = input;
  return (['sizes', 'spiceLevels', 'addOns'] as const).flatMap((slot) =>
    (local.modifiers?.[slot] ?? []).map(
      pairOf(idMap, target.modifiers?.[slot] ?? []),
    ),
  );
}

/** Each local library add-on with its brand group's counterpart. */
function libraryPairs(input: KeepInput): OptionPair[] {
  const brandOptions = input.targetGroups.flatMap((g) => g.options);
  return input.localGroups
    .flatMap((g) => g.options)
    .map(pairOf(input.idMap, brandOptions));
}

/** Inline options: overrides keep their prices; returns how many do. */
function keepOptions(acc: Acc, dropped: string[]): number {
  let kept = 0;
  for (const [o, to] of inlinePairs(acc.input)) {
    if (!to) dropped.push(o.name);
    else if (keepOption(acc, o, to)) kept++;
  }
  return kept;
}

/**
 * N1: library add-ons are never overridden (it would reprice every brand
 * item on the group at the outlet); a different price or availability is
 * reported against what the outlet charges for the brand add-on today (its
 * existing override, else the brand price).
 */
function libraryChanges(input: KeepInput, dropped: string[]): LibraryChange[] {
  const out: LibraryChange[] = [];
  for (const [o, to] of libraryPairs(input)) {
    if (!to) {
      dropped.push(o.name);
      continue;
    }
    const was = input.existing.get(`option:${to.id}`);
    const charged = dec(was?.price ?? to.price);
    const shown = was?.isAvailable ?? to.isAvailable !== false;
    const availabilityChanges = (o.isAvailable !== false) !== shown;
    if (charged.equals(dec(o.price)) && !availabilityChanges) continue;
    out.push({
      optionId: to.id,
      name: o.name,
      before: dec(o.price).toString(),
      after: charged.toString(),
      availabilityChanges,
    });
  }
  return out;
}

const taxOf = (i: MenuItem) =>
  [i.taxCode ?? '', i.taxCategory ?? '', String(i.customTaxRate ?? '')].join(
    '|',
  );

/** M3: the item's or a mapped variant's MRP differs. */
function mrpDiffers(input: KeepInput): boolean {
  const { local, target, idMap } = input;
  const m = (v: number | undefined) => dec(v ?? 0);
  if (!m(local.mrp).equals(m(target.mrp))) return true;
  return (local.variants ?? []).some((lv) => {
    const tv = target.variants?.find((v) => v.id === idMap[lv.id]);
    return !!tv && !m(lv.mrp ?? local.mrp).equals(m(tv.mrp ?? target.mrp));
  });
}

function groupChanges(input: KeepInput) {
  const reached = new Set(
    input.localGroups.map((g) => input.idMap[g.id]).filter(Boolean),
  );
  return {
    groupsDropped: input.localGroups
      .filter(
        (g) => !input.targetGroups.some((t) => t.id === input.idMap[g.id]),
      )
      .map((g) => g.name),
    groupsAdded: input.targetGroups
      .filter((t) => !reached.has(t.id))
      .map((t) => t.name),
  };
}

function droppedVariants(input: KeepInput): DroppedVariant[] {
  const { local, target, idMap } = input;
  return (local.variants ?? [])
    .filter((lv) => !target.variants?.some((v) => v.id === idMap[lv.id]))
    .map((lv) => ({
      label: variantLabel(
        { variantAxes: local.variantAxes ?? [] },
        { id: lv.id, values: lv.values },
      ),
      price: dec(lv.price ?? local.price).toString(),
    }));
}

export function keepPlan(input: KeepInput): KeepPlan {
  const { local, target } = input;
  const acc: Acc = { input, overrides: [], refused: false };
  const itemAfter = keep(acc, {
    kind: 'item',
    id: target.id,
    local: dec(local.price),
    brand: dec(target.price),
    brandRow: dec(target.price),
    mrp: mrpText(target.mrp),
    localAvailable: local.isAvailable !== false,
    brandAvailable: target.isAvailable !== false,
  });
  keepVariants(acc, itemAfter);
  const optionsDropped: string[] = [];
  const optionsKept = keepOptions(acc, optionsDropped);
  const library = libraryChanges(input, optionsDropped);
  return {
    overrides: acc.overrides,
    before: dec(local.price).toString(),
    after: itemAfter.toString(),
    refused: acc.refused,
    optionsKept,
    libraryChanges: library,
    taxChanges: taxOf(local) !== taxOf(target),
    mrpChanges: mrpDiffers(input),
    tax: { before: taxOf(local), after: taxOf(target) },
    mrp: { before: mrpText(local.mrp), after: mrpText(target.mrp) },
    optionsDropped,
    variantsDropped: droppedVariants(input),
    ...groupChanges(input),
  };
}

/**
 * A sibling's local id → brand id map: variants by SKU, barcode or values
 * (`variantMapOf`), inline options by list and name (`mapOption`), library
 * groups by name and their options by name.
 */
export function siblingIdMap(
  local: MenuItem,
  localGroups: readonly ModifierGroup[],
  target: MenuItem,
  targetGroups: readonly ModifierGroup[],
): Record<string, string> {
  return {
    [local.id]: target.id,
    ...variantMapOf(local, target).map,
    ...inlineOptionMap(local, target),
    ...libraryOptionMap(localGroups, targetGroups),
  };
}

/** Inline options by list and name (`mapOption`). */
function inlineOptionMap(
  local: MenuItem,
  target: MenuItem,
): Record<string, string> {
  const theirs = optionRowsOf(target).filter((o) => o.slot !== 'variant');
  const out: Record<string, string> = {};
  for (const o of optionRowsOf(local).filter((r) => r.slot !== 'variant')) {
    const to = mapOption(o.id, o, theirs, undefined, []);
    if (to !== null) out[o.id] = to;
  }
  return out;
}

/** Library groups by name, their options by name. */
function libraryOptionMap(
  localGroups: readonly ModifierGroup[],
  targetGroups: readonly ModifierGroup[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const g of localGroups) {
    const tg = targetGroups.find((t) => norm(t.name) === norm(g.name));
    if (tg) Object.assign(out, groupOptionMap(g, tg));
  }
  return out;
}

/** One local group and its brand twin: the group id and its options by name. */
function groupOptionMap(
  g: ModifierGroup,
  tg: ModifierGroup,
): Record<string, string> {
  const out: Record<string, string> = { [g.id]: tg.id };
  for (const o of g.options) {
    const to = tg.options.find((t) => norm(t.name) === norm(o.name));
    if (to) out[o.id] = to.id;
  }
  return out;
}
