import type { InventoryItem, ItemRecipe, RecipeLine, SaveItemRecipeInput } from './api';
import { compareQty, qtyForWire, toMilli } from './quantity';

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

export function lineDraftFrom(line: RecipeLine): RecipeLineDraft {
  return {
    key: nextKey(),
    inventoryItemId: line.inventoryItemId,
    name: line.name,
    kind: line.kind,
    baseUnit: line.baseUnit,
    displayUnit: line.displayUnit,
    units: [],
    qty: trimQty(line.qty),
    unit: line.unit,
    yieldPct: line.yieldPct,
    fullYield: line.yieldPctOverride !== null && compareQty(line.yieldPctOverride, '100') !== -1,
    grossBase: line.grossBase,
    lineCost: line.lineCost ?? null,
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
