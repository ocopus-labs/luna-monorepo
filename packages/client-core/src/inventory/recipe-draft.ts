import type { InventoryItem, ItemRecipe, RecipeLine, SaveItemRecipeInput } from './api';
import { compareQty, qtyForWire, toMilli, unitFactorMilli } from './quantity';

/**
 * The catalog item's Recipe section as an editable draft (inventory-brief
 * §5.2, D7): the base recipe rows, a mode per size (base ×1, scaled, or its
 * own recipe), add lines per add-on, and "Stop selling when out". Quantities
 * stay the strings the cashier typed; the server converts and costs them.
 */

export interface RecipeLineDraft {
  /** Stable row key for the list. */
  readonly key: string;
  inventoryItemId: string;
  name: string;
  kind: string;
  baseUnit: string;
  displayUnit: string;
  /** The ingredient's own units (Bag, Cup), when known. */
  units: { name: string; factorBase: string }[];
  qty: string;
  unit: string;
  /** The ingredient's yield %, as a decimal string ('90.00'). */
  yieldPct: string;
  /** "Use 100 % here" (already peeled). */
  fullYield: boolean;
  /** Server figures for a saved row (display only). */
  grossBase: string | null;
  lineCost: string | null;
  /** Cost roles only: ₹ per base unit, to cost the row live (CE-11). */
  avgCostBase: string | null;
  archived: boolean;
}

export type SizeMode = 'base' | 'scale' | 'replace';

export interface SizeRecipeDraft {
  mode: SizeMode;
  scaleFactor: string;
  lines: RecipeLineDraft[];
}

export interface RecipeDraft {
  lines: RecipeLineDraft[];
  stopWhenOut: boolean;
  /** By size option id. */
  sizes: Record<string, SizeRecipeDraft>;
  /** By add-on option id: the lines it adds. */
  addOns: Record<string, RecipeLineDraft[]>;
}

let seq = 0;
const nextKey = () => `rl-${++seq}`;

function trimQty(v: string): string {
  if (!v.includes('.')) return v;
  return v.replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * A saved row in one of the ingredient's own units (Bag, Cup): the recipe
 * line doesn't carry the item's units, so its factor is read back from the
 * saved quantity (base ÷ qty), enough to cost the row live as it's edited.
 */
function ownUnitOf(line: RecipeLine): { name: string; factorBase: string }[] {
  if (unitFactorMilli(line.unit, line.baseUnit) !== null) return [];
  const qty = Number(line.qty);
  const base = Number(line.qtyBase);
  if (!(qty > 0) || !(base > 0)) return [];
  return [{ name: line.unit, factorBase: String(base / qty) }];
}

export function lineDraftFrom(line: RecipeLine): RecipeLineDraft {
  return {
    key: nextKey(),
    inventoryItemId: line.inventoryItemId,
    name: line.name,
    kind: line.kind,
    baseUnit: line.baseUnit,
    displayUnit: line.displayUnit,
    units: ownUnitOf(line),
    qty: trimQty(line.qty),
    unit: line.unit,
    yieldPct: line.yieldPct,
    fullYield: line.yieldPctOverride !== null && compareQty(line.yieldPctOverride, '100') !== -1,
    grossBase: line.grossBase,
    lineCost: line.lineCost ?? null,
    avgCostBase: line.avgCostBase ?? null,
    archived: line.archived,
  };
}

/** A new row for an ingredient picked from the stock list. */
export function lineDraftFor(item: InventoryItem): RecipeLineDraft {
  const unit = item.baseUnit === 'g' ? 'g' : item.baseUnit === 'ml' ? 'ml' : 'piece';
  return {
    key: nextKey(),
    inventoryItemId: item.id,
    name: item.name,
    kind: item.kind,
    baseUnit: item.baseUnit,
    displayUnit: item.displayUnit,
    units: item.units.map((u) => ({ name: u.name, factorBase: u.factorBase })),
    qty: '',
    unit,
    yieldPct: item.yieldPct,
    fullYield: false,
    grossBase: null,
    lineCost: null,
    avgCostBase: item.avgCostBase ?? null,
    archived: !item.isActive,
  };
}

export function recipeDraftFrom(
  recipe: ItemRecipe | null | undefined,
  options: { sizeIds: readonly string[]; addOnIds: readonly string[] },
): RecipeDraft {
  const sizes: Record<string, SizeRecipeDraft> = {};
  for (const id of options.sizeIds) sizes[id] = { mode: 'base', scaleFactor: '1.5', lines: [] };
  const addOns: Record<string, RecipeLineDraft[]> = {};
  for (const id of options.addOnIds) addOns[id] = [];
  for (const o of recipe?.options ?? []) {
    if (!o.optionId) continue;
    if (o.optionId in sizes) {
      sizes[o.optionId] =
        o.mode === 'scale'
          ? { mode: 'scale', scaleFactor: trimQty(o.scaleFactor ?? '1'), lines: [] }
          : { mode: 'replace', scaleFactor: '1.5', lines: o.lines.map(lineDraftFrom) };
    } else if (o.optionId in addOns) {
      addOns[o.optionId] = o.lines.map(lineDraftFrom);
    }
  }
  return {
    lines: (recipe?.base?.lines ?? []).map(lineDraftFrom),
    stopWhenOut: recipe?.stopWhenOut ?? true,
    sizes,
    addOns,
  };
}

/**
 * A row's cost as it stands in the editor (CE-11), in ₹, unrounded: net
 * quantity in base units, grossed up for the yield (or 100 % when "Use
 * 100 % here"), times the average cost, as the server's `lineCost`. An empty
 * quantity is 0. Null when it can't be costed here (no cost figure, a
 * quantity that isn't a number, a unit with no known factor).
 */
export function draftLineCost(l: RecipeLineDraft): number | null {
  if (l.avgCostBase === null) return null;
  if (l.qty.trim() === '') return 0;
  const net = netBaseOf(l);
  return net === null ? null : grossFor(net, l) * Number(l.avgCostBase);
}

/** The typed quantity in base units, or null if it can't be read. */
function netBaseOf(l: RecipeLineDraft): number | null {
  const qty = toMilli(l.qty);
  const factor = unitFactorMilli(l.unit, l.baseUnit, l.units);
  if (qty === null || qty < 0n) return null;
  if (factor === null) return null;
  return (Number(qty) / 1000) * (Number(factor) / 1000);
}

/** Net grossed up for the yield, as the server's `grossForYield`. */
function grossFor(net: number, l: RecipeLineDraft): number {
  const y = l.fullYield ? 100 : Number(l.yieldPct);
  return y > 0 && y < 100 ? (net * 100) / y : net;
}

/** ₹ to the paisa, as the server's decimal strings. */
const money = (v: number) => (Math.round(v * 100) / 100).toFixed(2);

/** A row's live cost as a money string, or null (shown as "—"). */
export function draftLineCostText(l: RecipeLineDraft): string | null {
  const c = draftLineCost(l);
  return c === null ? null : money(c);
}

export interface DraftCosting {
  foodCost: string;
  /** 1 dp, null without a price. */
  foodCostPct: string | null;
  margin: string;
  high: boolean;
}

/**
 * Food cost, % of price and margin from the rows as they stand (CE-11:
 * the editor read ₹0 until saved), rounded once at the end like the
 * server's `recipeCost`. Null if any row can't be costed here, so the
 * caller falls back to the saved figures.
 */
export function draftCosting(
  lines: readonly RecipeLineDraft[],
  opts: { price: string | number | null | undefined; targetPct: number | null | undefined },
): DraftCosting | null {
  let sum = 0;
  for (const l of lines) {
    const c = draftLineCost(l);
    if (c === null) return null;
    sum += c;
  }
  const cost = Math.round(sum * 100) / 100;
  const price = Number(opts.price ?? 0);
  const pct = price > 0 ? Math.round((cost * 1000) / price) / 10 : null;
  return {
    foodCost: money(cost),
    foodCostPct: pct === null ? null : pct.toFixed(1),
    margin: money(price - cost),
    high: pct !== null && opts.targetPct != null && pct > opts.targetPct,
  };
}

type ToQty = (v: string) => number | string;

const lineWith = (toQty: ToQty) => (l: RecipeLineDraft) => ({
  inventoryItemId: l.inventoryItemId,
  qty: toQty(l.qty),
  unit: l.unit,
  ...(l.fullYield ? { yieldPctOverride: 100 } : {}),
});

/** One validated draft row as the recipe DTO's line. */
export const recipeLineBody = lineWith(qtyForWire) as (l: RecipeLineDraft) => {
  inventoryItemId: string;
  qty: number;
  unit: string;
  yieldPctOverride?: number;
};

/** A row the server would refuse before it's sent: no ingredient or no quantity. */
export function lineProblem(l: RecipeLineDraft): string | null {
  if (!l.inventoryItemId) return 'Pick an ingredient';
  const q = l.qty.trim();
  if (!q || (toMilli(q) ?? 0n) <= 0n) return 'Enter a quantity above 0';
  if (!/^\d+(\.\d{1,3})?$/.test(q)) return 'Up to 3 decimals';
  return null;
}

function bodyOf(draft: RecipeDraft, toQty: ToQty) {
  const line = lineWith(toQty);
  const options: Record<string, unknown>[] = [];
  for (const [optionId, s] of Object.entries(draft.sizes)) {
    if (s.mode === 'scale') {
      options.push({ optionId, mode: 'scale', scaleFactor: toQty(s.scaleFactor) });
    } else if (s.mode === 'replace' && s.lines.length) {
      options.push({ optionId, mode: 'replace', lines: s.lines.map(line) });
    }
  }
  for (const [optionId, lines] of Object.entries(draft.addOns)) {
    if (lines.length) options.push({ optionId, mode: 'add', lines: lines.map(line) });
  }
  return {
    base: draft.lines.length ? { lines: draft.lines.map(line) } : null,
    options,
    stopWhenOut: draft.stopWhenOut,
  };
}

/** The `PUT …/recipe` body: the item's whole recipe set (validate the draft first). */
export function recipeSaveBody(draft: RecipeDraft): SaveItemRecipeInput {
  return bodyOf(draft, qtyForWire) as SaveItemRecipeInput;
}

/** A stable fingerprint of the draft, for dirty tracking. */
export function recipeFingerprint(draft: RecipeDraft): string {
  // Entries as typed: a half-typed row ("", "1.") is still a change.
  return JSON.stringify(bodyOf(draft, (v) => v.trim()));
}
