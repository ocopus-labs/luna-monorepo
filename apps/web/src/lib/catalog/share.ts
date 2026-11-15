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
    [l.taxChanges, () => m.catalog_share_tax_changes()],
    [l.mrpChanges, () => m.catalog_share_mrp_changes()],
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
