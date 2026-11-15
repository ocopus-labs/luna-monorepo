import type { CatalogItem, CatalogOption } from '@ocopus/client-core';
import { cellMoneyText, toNumber } from '@ocopus/ui';

/**
 * CQ-20 (R-14, A-31): the item page lists what a guest or the till picks
 * from, so a save can be checked without opening the editor: "Half · Full
 * +₹280". An option's price is what it adds; a free one shows its name
 * only. Options switched off today still show (they're on the item).
 */
export function optionsText(options: readonly CatalogOption[], currency: string): string {
  return [...options]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((o) => {
      const price = toNumber(o.price) ?? 0;
      if (price === 0) return o.name;
      const money = cellMoneyText(Math.abs(price), currency)?.short ?? '';
      return `${o.name} ${price < 0 ? '−' : '+'}${money}`;
    })
    .join(' · ');
}

export interface OptionRow {
  readonly key: 'sizes' | 'spiceLevels' | 'addOns' | 'removals';
  readonly text: string;
}

/** The item's own option lists that have anything in them, in editor order. */
export function itemOptionRows(
  item: Pick<CatalogItem, 'modifiers'>,
  currency: string,
): OptionRow[] {
  const { sizes, spiceLevels, addOns, removals } = item.modifiers;
  const rows: OptionRow[] = [];
  if (sizes.length) rows.push({ key: 'sizes', text: optionsText(sizes, currency) });
  if (spiceLevels.length)
    rows.push({ key: 'spiceLevels', text: optionsText(spiceLevels, currency) });
  if (addOns.length) rows.push({ key: 'addOns', text: optionsText(addOns, currency) });
  if (removals.length) rows.push({ key: 'removals', text: removals.join(' · ') });
  return rows;
}
