import {
  formatMoney,
  type ShareExclusion,
  type ShareLink,
  type ShareOutlet,
  type ShareView,
} from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * ML-5 "Share with all locations": the words of a share / match review. The
 * server decides everything (matches, blockers, prices kept); this only says
 * it, so the review and the write can't disagree.
 */

export function matchedByText(by: ShareLink['matchedBy']): string {
  if (by === 'source') return m.catalog_share_by_source();
  return by === 'code' ? m.catalog_share_by_code() : m.catalog_share_by_style();
}

/** What a link does to the location's price, in one line. */
export function priceText(l: ShareLink, currency: string): string {
  const money = (v: string) => formatMoney(v, currency);
  if (l.priceRefused) {
    return m.catalog_share_price_moves({ from: money(l.priceBefore), to: money(l.priceAfter) });
  }
  if (l.priceKept) return m.catalog_share_price_kept({ price: money(l.priceAfter) });
  return m.catalog_share_price_same({ price: money(l.priceAfter) });
}

/** The other facts of a link worth knowing before it is written. */
export function linkNotes(l: ShareLink, currency: string): string[] {
  const list = (xs: readonly string[]) => xs.join(', ');
  const sizes = l.droppedVariants.map((v) => `${v.label} (${formatMoney(v.price, currency)})`);
  // [applies, words]: each fact said only when it holds.
  const notes: Array<[boolean, () => string]> = [
    [
      l.taxChanges,
      () => m.catalog_share_tax_from_to({ from: taxText(l.taxBefore), to: taxText(l.taxAfter) }),
    ],
    [
      l.mrpChanges,
      () =>
        m.catalog_share_mrp_from_to({
          from: mrpText(l.mrpBefore, currency),
          to: mrpText(l.mrpAfter, currency),
        }),
    ],
    [
      l.libraryChanges.length > 0,
      () =>
        m.catalog_share_library_changes({
          options: list(
            l.libraryChanges.map(
              (c) =>
                `${c.name} ${formatMoney(c.before, currency)} → ${formatMoney(c.after, currency)}`,
            ),
          ),
        }),
    ],
    [
      l.libraryRecipesCopied > 0,
      () => m.catalog_share_library_recipes({ count: String(l.libraryRecipesCopied) }),
    ],
    [
      l.libraryRecipesKept.length > 0,
      () => m.catalog_share_library_recipes_kept({ names: list(l.libraryRecipesKept) }),
    ],
    [l.optionsKept > 0, () => m.catalog_share_options_kept({ count: String(l.optionsKept) })],
    [
      l.optionsDropped.length > 0,
      () => m.catalog_share_options_dropped({ names: list(l.optionsDropped) }),
    ],
    [l.variantsAdded > 0, () => m.catalog_share_sizes_added({ count: String(l.variantsAdded) })],
    [sizes.length > 0, () => m.catalog_share_sizes_dropped({ sizes: list(sizes) })],
    [
      l.groupsDropped.length > 0,
      () => m.catalog_share_groups_dropped({ groups: list(l.groupsDropped) }),
    ],
    [l.groupsAdded.length > 0, () => m.catalog_share_groups_added({ groups: list(l.groupsAdded) })],
    [l.groupsLeft.length > 0, () => m.catalog_share_groups_left({ groups: list(l.groupsLeft) })],
    [l.openOrders > 0, () => m.catalog_share_open_orders({ count: String(l.openOrders) })],
  ];
  return notes.filter(([on]) => on).map(([, words]) => words());
}

/** `code|category|rate` as people read it: "HSN 6211, 5%". */
export function taxText(key: string): string {
  const [code, category, rate] = key.split('|');
  const parts = [
    code ? m.catalog_share_hsn({ code }) : '',
    rate ? `${rate}%` : (category ?? ''),
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : m.catalog_share_tax_default();
}

/**
 * R3-2: a new brand item's sizes and own options with their prices, one
 * line each ("Sizes: M ₹999 · L ₹1,100"); none when it has neither.
 */
export function copyPriceLines(
  item: Pick<ShareView['items'][number], 'sizePrices' | 'optionPrices'>,
  currency: string,
): string[] {
  const list = (ps: readonly { label: string; price: string }[]) =>
    ps.map((p) => `${p.label} ${formatMoney(p.price, currency)}`).join(' · ');
  return [
    item.sizePrices.length
      ? m.catalog_share_new_at_sizes({ list: list(item.sizePrices) })
      : '',
    item.optionPrices.length
      ? m.catalog_share_new_at_options({ list: list(item.optionPrices) })
      : '',
  ].filter(Boolean);
}

function mrpText(v: string | null, currency: string): string {
  return v ? formatMoney(v, currency) : m.catalog_share_no_mrp();
}

/** The whole plan's counts in one line (the list stops at 500 links). */
export function summaryText(view: ShareView): string {
  const s = view.summary;
  return m.catalog_share_summary({
    links: String(s.links),
    kept: String(s.priceKept),
    refused: String(s.priceRefused),
    tax: String(s.taxChanges),
  });
}

/** Why a location takes no part. */
export function skippedText(o: ShareOutlet): string {
  if (o.reason === 'console_access') return m.catalog_share_skip_console({ name: o.name });
  if (o.reason === 'other_currency') return m.catalog_share_skip_currency({ name: o.name });
  return m.catalog_share_skip_inactive({ name: o.name });
}

const key = (e: ShareExclusion) => `${e.businessId}\u0000${e.itemId}`;

/** `list` with `e` added, or removed when it is there. */
export function toggleExclusion(
  list: readonly ShareExclusion[],
  e: ShareExclusion,
): ShareExclusion[] {
  const k = key(e);
  return list.some((x) => key(x) === k) ? list.filter((x) => key(x) !== k) : [...list, e];
}

export const isExcluded = (list: readonly ShareExclusion[], e: ShareExclusion) =>
  list.some((x) => key(x) === key(e));
