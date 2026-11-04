import type { CatalogCategory, ProductSuggestion } from '@ocopus/client-core';
import type { MenuItemDraft } from '@ocopus/validation';

/**
 * Scan product suggestion (the item editor): what a suggestion fills in,
 * and how to take it back. Only empty fields are filled, nothing is saved,
 * and Clear restores every field the person hasn't changed since.
 */

/** What the editor shows about a lookup. */
export type SuggestionState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'found'; source: string }
  | { kind: 'none' }
  | { kind: 'failed' };

/** The fields a suggestion may fill. */
type Filled = Pick<MenuItemDraft, 'name' | 'description' | 'categoryId' | 'image'>;

export interface AppliedSuggestion {
  readonly code: string;
  readonly suggestion: ProductSuggestion;
  /** The values the fields had before. */
  readonly before: Partial<Filled>;
  /** What the suggestion put in each field it filled. */
  readonly filled: Partial<Filled>;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The item name: the product's name, led by its brand when the name
 * doesn't carry it, with its net quantity ("Nutella 400 g") when the name
 * doesn't say it (there's no size field: shops sell 200 g and 400 g apart).
 */
export function suggestedName(s: ProductSuggestion): string {
  let name = s.name.trim();
  const brand = s.brand?.split(',')[0]?.trim();
  if (brand && !name.toLowerCase().includes(brand.toLowerCase())) name = `${brand} ${name}`;
  const q = s.netQuantity;
  if (q && !new RegExp(`(^|[^\\d.,])${escape(q.value)}\\s*[a-z]`, 'i').test(name)) {
    name = `${name} ${q.text}`;
  }
  return name.slice(0, 100);
}

/** Lower case words, a plural `s` dropped ("Sweet spreads" → ["sweet", "spread"]). */
function words(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
}

/**
 * One of the business's own categories for the suggestion, never a new
 * one: an exact name match on the most specific term first, else a
 * category whose words all appear in a term ("Spreads" for "Sweet
 * spreads"). `null` when nothing fits.
 */
export function matchCategory(
  s: ProductSuggestion,
  categories: readonly Pick<CatalogCategory, 'id' | 'name'>[],
): string | null {
  const cats = categories
    .map((c) => ({ id: c.id, words: words(c.name) }))
    .filter((c) => c.words.length > 0);
  const terms = [s.categoryHint, ...s.categoryTerms].filter((t): t is string => !!t).map(words);
  for (const t of terms) {
    const key = t.join(' ');
    const exact = cats.find((c) => c.words.join(' ') === key);
    if (exact) return exact.id;
  }
  for (const t of terms) {
    const hit = cats.find((c) => c.words.every((w) => t.includes(w)));
    if (hit) return hit.id;
  }
  return null;
}

/** Fill the empty fields of `draft` from `s` (in place); what was filled, to clear it later. */
export function applySuggestion(
  draft: MenuItemDraft,
  code: string,
  s: ProductSuggestion,
  categories: readonly Pick<CatalogCategory, 'id' | 'name'>[],
): AppliedSuggestion {
  const before: Partial<Filled> = {};
  const filled: Partial<Filled> = {};
  const fill = <K extends keyof Filled>(key: K, value: Filled[K] | null | undefined) => {
    if (value === null || value === undefined || value === '') return;
    before[key] = draft[key];
    filled[key] = value;
    draft[key] = value;
  };
  if (!draft.name.trim()) fill('name', suggestedName(s));
  if (!draft.description.trim() && s.brand) fill('description', s.brand.slice(0, 500));
  if (!draft.categoryId) fill('categoryId', matchCategory(s, categories));
  if (!draft.image && s.imageUrl) {
    fill('image', s.imageUrl);
    draft.imageCredit = null;
  }
  return { code, suggestion: s, before, filled };
}

/** Undo a suggestion: each field it filled and nobody changed since goes back. */
export function clearSuggestion(draft: MenuItemDraft, applied: AppliedSuggestion): void {
  for (const key of Object.keys(applied.filled) as (keyof Filled)[]) {
    if (draft[key] !== applied.filled[key]) continue;
    (draft as Record<keyof Filled, unknown>)[key] = applied.before[key];
  }
}

/** True while the draft still shows the suggestion's own photo (it is copied on save). */
export function keepsSuggestedPhoto(
  draft: Pick<MenuItemDraft, 'image'>,
  applied: AppliedSuggestion | null,
): boolean {
  return !!applied?.filled.image && draft.image === applied.filled.image;
}

/** The credit shown under the photo ("Open Food Facts contributors, CC BY-SA"). */
export const creditLine = (s: ProductSuggestion): string => `${s.credit.text}, ${s.credit.license}`;
