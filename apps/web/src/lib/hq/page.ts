import {
  formatCount,
  formatDate,
  formatDateKey,
  formatTime,
  type BrandCoverageSummary,
} from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { verticalOf, type Vertical } from '@ocopus/domain/browser';
import { namesText } from '@ocopus/ui';

/**
 * UI-4a: the words every Brand HQ page puts in its shared parts
 * (archetypes.md §1 slots, §7 copy). Text only: the pages render it in
 * `PageHeader meta` and `Section footnote`, so there is no private header,
 * notice or footnote component (UI-3 `private-copy`).
 *
 * Plan words stay out of the page chrome: the header says how many outlets
 * the page covers ("9 outlets · Updated 10:42"), and the outlets a report
 * leaves out are named once, in the footnote of the section they would
 * have been in.
 */

/** Every outlet of the brand the caller sees, read or not. */
export function outletTotal(coverage: BrandCoverageSummary | null | undefined): number {
  return coverage ? coverage.covered + coverage.grace + coverage.uncovered : 0;
}

/**
 * The header's meta line: "9 outlets · Updated 10:42", plus
 * "2 read only" while outlets are in their grace after a plan ended.
 */
export function hqMeta(
  coverage: BrandCoverageSummary | null | undefined,
  asOf?: string | null,
): string[] {
  const parts: string[] = [];
  const total = outletTotal(coverage);
  if (total > 0) parts.push(m.hq_meta_outlets({ count: total }));
  if (coverage && coverage.grace > 0) {
    parts.push(m.hq_meta_read_only({ count: coverage.grace }));
  }
  if (asOf) parts.push(m.hq_updated_at({ time: formatTime(asOf) }));
  return parts;
}

/** The outlets a report leaves out, as one footnote sentence (names only). */
export function notIncludedText(outlets: readonly { name: string }[]): string | null {
  if (outlets.length === 0) return null;
  return m.hq_not_included({
    count: outlets.length,
    names: namesText(outlets.map((o) => o.name)),
  });
}

/**
 * The outlet's name for folded-row sentences and chart labels, where the
 * brand is already the page's subject: the words it shares with the start
 * of the brand's name dropped ("Trendz Andheri" in Trendz Fashion →
 * "Andheri"), but only when what is left is its own: a remainder made only
 * of brand words, or nothing, keeps the full name ("Mehta Fashions" in
 * Mehta Fashions Group stays "Mehta Fashions", never "Fashions"; CQ-25).
 * Tables and links always show the full name.
 */
export function shortOutletName(name: string, brandName: string): string {
  const words = name.trim().split(/\s+/);
  const brand = brandName.trim().toLocaleLowerCase().split(/\s+/);
  const sameAt = (i: number) => words[i]?.toLocaleLowerCase() === brand[i];
  let shared = 0;
  while (shared < words.length && sameAt(shared)) shared++;
  const rest = words.slice(shared);
  const own = rest.some((w) => !brand.includes(w.toLocaleLowerCase()));
  return shared > 0 && own ? rest.join(' ') : name;
}

/** CQ-25: a report note naming an outlet counted only from its join. */
export interface CountingFromNote {
  readonly businessId: string;
  readonly name: string;
  readonly joinedAt: string;
  readonly timeZone: string;
  readonly from: string;
  readonly clip: 'instant' | 'books';
}

/**
 * CQ-25: "Counting from {date}, when {outlet} joined", one sentence per
 * outlet a report counts only from its join (HQ never reads an outlet's
 * history from before; the figures are already clipped, this says so).
 * Dates on the outlet's own clock; `year` is the balance sheet's profit
 * for the year (positions are as of the date).
 */
export function countingFromTexts(
  notes: readonly CountingFromNote[],
  report: 'sales' | 'books' | 'year' = 'sales',
): { id: string; text: string }[] {
  return notes.map((n) => {
    const opts = { timeZone: n.timeZone };
    const joinDay = formatDateKey(n.from);
    const outlet = n.name;
    let text: string;
    if (report === 'year') {
      text = m.hq_counting_year_profit({ outlet, date: joinDay });
    } else if (n.clip === 'instant') {
      text = m.hq_counting_from_join_time({
        outlet,
        date: formatDate(n.joinedAt, opts),
        time: formatTime(n.joinedAt, opts),
      });
    } else {
      text = m.hq_counting_from_first_day({ outlet, date: joinDay });
    }
    return { id: n.businessId, text };
  });
}

/**
 * CQ-25: whose words Brand HQ uses (menu and guests for food, catalog and
 * customers for retail): the one vertical every outlet shares, else the
 * neutral words. Pass the outlets' business types.
 */
export function brandVertical(types: readonly (string | null | undefined)[]): Vertical {
  const verticals = new Set(types.map((t) => verticalOf(t)));
  const [only] = verticals;
  return verticals.size === 1 && only ? only : 'default';
}

/**
 * Whether the caller can open an outlet's own pages from HQ: HQ manages
 * it there (`hq_access = manager`), it is live, and the role isn't viewer.
 */
export function outletOpenable(
  role: string,
  o: { readonly hqAccess: string | null; readonly status: string },
): boolean {
  return role !== 'viewer' && o.hqAccess === 'manager' && o.status === 'active';
}

/**
 * CQ-25: what HQ › Replenish says when nothing is suggested and no outlet
 * has a reorder rule. Suggestions come only from rules; an outlet with par
 * levels alone is told so, with a link to set rules where HQ can open one.
 */
export function roFirstRun(o: {
  parOnly: number;
  unruledItems: number;
  unruledOutlets: number;
  setRulesHref: string | null;
  stockHref: string;
}): { description: string; action: { label: string; href: string } } {
  const description = o.parOnly
    ? m.hq_ro_first_body_par({ count: o.parOnly })
    : o.unruledItems
      ? m.hq_ro_first_body_out({ items: formatCount(o.unruledItems), count: o.unruledOutlets })
      : m.hq_ro_first_body();
  const action = o.setRulesHref
    ? { label: m.hq_ro_set_rules(), href: o.setRulesHref }
    : { label: m.hq_nav_stock(), href: o.stockHref };
  return { description, action };
}

/** Where an owner compares plans (the account's billing page). */
export const PLANS_HREF = '/dashboard/billing';
