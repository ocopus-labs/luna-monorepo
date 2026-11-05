import { parsePrice, type StarterPick } from '@ocopus/client-core';
import type {
  StarterCategory,
  StarterEntry,
  StarterItem,
  StarterPack,
} from '@ocopus/domain/starter-library';

/**
 * RX-71: the starter-library picker's logic, kept out of the component so it
 * can be tested: the search, the category groups, the "select all" state,
 * what a submit sends and the preview of what it creates.
 */

export interface StarterGroup {
  readonly category: StarterCategory;
  readonly items: readonly StarterItem[];
}

const fold = (s: string) => s.normalize('NFC').toLowerCase().trim();

/** A name in any of the three languages, or the HSN, contains the query. */
export function starterMatches(item: StarterItem, query: string): boolean {
  const q = fold(query);
  if (!q) return true;
  return [item.name, item.hi, item.mr, item.hsn].some((t) => fold(t).includes(q));
}

/** The pack's categories (in pack order) with their matching items; empty ones dropped. */
export function starterGroups(
  pack: StarterPack,
  opts: { query?: string; category?: string | null } = {},
): StarterGroup[] {
  return pack.categories
    .filter((c) => !opts.category || c.key === opts.category)
    .map((category) => ({
      category,
      items: pack.items.filter(
        (i) => i.category === category.key && starterMatches(i, opts.query ?? ''),
      ),
    }))
    .filter((g) => g.items.length > 0);
}

/** How a "select all" box shows for some items: every one, some or none picked. */
export function pickState(
  items: readonly Pick<StarterItem, 'id'>[],
  picked: ReadonlySet<string>,
): 'all' | 'some' | 'none' {
  const n = items.filter((i) => picked.has(i.id)).length;
  return n === 0 ? 'none' : n === items.length ? 'all' : 'some';
}

/** Ticking "select all" picks every item shown; unticking drops them. */
export function togglePicks(
  picked: Set<string>,
  items: readonly Pick<StarterItem, 'id'>[],
  on: boolean,
): void {
  for (const i of items) {
    if (on) picked.add(i.id);
    else picked.delete(i.id);
  }
}

/** A typed price as the API takes it: a positive amount, or nothing (needs a price). */
export function pickPrice(text: string | undefined): number | undefined {
  return parsePrice(text ?? '') ?? undefined;
}

/** The request body: ids in pick order, each with its price when one was typed. */
export function starterPicks(
  ids: readonly string[],
  prices: Readonly<Record<string, string>>,
): StarterPick[] {
  return ids.map((id) => {
    const price = pickPrice(prices[id]);
    return price === undefined ? { id } : { id, price };
  });
}

export interface StarterPreview {
  readonly items: number;
  readonly categories: number;
  readonly priced: number;
  readonly unpriced: number;
  /** Variants the sizes make (before any the catalog already has). */
  readonly variants: number;
}

/** What a submit creates, for the summary above the button. */
export function starterPreview(
  entries: readonly StarterEntry[],
  prices: Readonly<Record<string, string>>,
): StarterPreview {
  const categories = new Set(entries.map((e) => `${e.pack.id}.${e.category.key}`));
  const priced = entries.filter((e) => pickPrice(prices[e.item.id]) !== undefined).length;
  const variants = entries.reduce(
    (n, e) => n + (e.item.axes ?? []).reduce((p, a) => p * a.values.length, e.item.axes ? 1 : 0),
    0,
  );
  return {
    items: entries.length,
    categories: categories.size,
    priced,
    unpriced: entries.length - priced,
    variants,
  };
}

/** Picked entries grouped by their category, in pick order. */
export function groupEntries(
  entries: readonly StarterEntry[],
): { key: string; category: StarterCategory; entries: StarterEntry[] }[] {
  const out = new Map<
    string,
    { key: string; category: StarterCategory; entries: StarterEntry[] }
  >();
  for (const e of entries) {
    const key = `${e.pack.id}.${e.category.key}`;
    const g = out.get(key) ?? { key, category: e.category, entries: [] };
    g.entries.push(e);
    out.set(key, g);
  }
  return [...out.values()];
}
