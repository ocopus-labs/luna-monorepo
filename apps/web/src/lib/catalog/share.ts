import {
  formatMoney,
  type ShareExclusion,
  type ShareLink,
  type ShareOutlet,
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
export function linkNotes(l: ShareLink): string[] {
  const out: string[] = [];
  if (l.taxChanges) out.push(m.catalog_share_tax_changes());
  if (l.variantsAdded > 0)
    out.push(m.catalog_share_sizes_added({ count: String(l.variantsAdded) }));
  if (l.variantsDropped > 0) {
    out.push(m.catalog_share_sizes_dropped({ count: String(l.variantsDropped) }));
  }
  if (l.groupsLeft.length)
    out.push(m.catalog_share_groups_left({ groups: l.groupsLeft.join(', ') }));
  return out;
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
