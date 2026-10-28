import { formatTime, type BrandCoverageSummary } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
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
 * The outlet's name without the brand's own first word ("Trendz Andheri" in
 * Trendz Fashion → "Andheri"), for folded-row sentences where the brand is
 * already the page's subject. The full name stays in tables and links.
 */
export function shortOutletName(name: string, brandName: string): string {
  const word = brandName.trim().split(/\s+/)[0];
  if (!word) return name;
  const prefix = `${word} `;
  return name.startsWith(prefix) && name.length > prefix.length
    ? name.slice(prefix.length)
    : name;
}

/** Where an owner compares plans (the account's billing page). */
export const PLANS_HREF = '/dashboard/billing';
