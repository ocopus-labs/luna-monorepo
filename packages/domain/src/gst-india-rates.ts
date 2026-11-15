/**
 * CQ-18: the GST rates a new item can carry in India, as data.
 *
 * Effective 22 Sep 2025 (GST 2.0, 56th GST Council, Notification
 * 9/2025-Central Tax (Rate) of 17 Sep 2025): Nil, the special rates (0.25%,
 * 1.5%, 3% for gold, silver and jewellery), the two slabs (5%, 18%) and the
 * demerit rate (40%). The 12% and 28% slabs were removed. Tobacco and pan
 * masala stayed at 28% plus compensation cess until the cess went to Nil on
 * 1 Feb 2026 (Notification 03/2025-Compensation Cess (Rate) of 31 Dec 2025),
 * when they moved to 40% (biris 18%).
 *
 * A rate here is offered when an item is created or edited. A rate stored
 * before that (12%, 28%) is still read and charged exactly as stored: it is
 * never rewritten, only flagged for the owner to review.
 */
export const GST_INDIA_RATES = [0, 0.25, 1.5, 3, 5, 18, 40] as const;
export type GstIndiaRate = (typeof GST_INDIA_RATES)[number];

/** Slabs GST 2.0 removed. Still readable on items and orders saved before. */
export const GST_INDIA_RETIRED_RATES = [12, 28] as const;

/** The date the current list took effect (IST). */
export const GST_INDIA_RATES_EFFECTIVE = '2025-09-22';

/** Whether `rate` is in the GST schedule in force (see `GST_INDIA_RATES`). */
export function isCurrentGstIndiaRate(rate: number): boolean {
  return (GST_INDIA_RATES as readonly number[]).includes(rate);
}

/**
 * Whether a stored rate should be flagged for review: a number that is not
 * in the current schedule (a retired 12%/28% slab, or any other figure).
 * An empty or unparsable value is not flagged; the form validates that.
 */
export function needsGstRateReview(
  rate: string | number | null | undefined,
): boolean {
  if (rate === null || rate === undefined) return false;
  const n =
    typeof rate === 'number' ? rate : rate.trim() === '' ? NaN : Number(rate);
  return Number.isFinite(n) && !isCurrentGstIndiaRate(n);
}

/**
 * The rates a GST rate picker offers: the current schedule, plus the value
 * already stored when it is outside it, so a picker never blanks or swaps a
 * saved rate. `retired` marks that extra option.
 */
export function gstIndiaRateChoices(
  stored?: number | null,
): { rate: number; retired: boolean }[] {
  const out: { rate: number; retired: boolean }[] = GST_INDIA_RATES.map(
    (rate) => ({
      rate,
      retired: false,
    }),
  );
  if (
    stored !== null &&
    stored !== undefined &&
    Number.isFinite(stored) &&
    !isCurrentGstIndiaRate(stored)
  ) {
    out.push({ rate: stored, retired: true });
    out.sort((a, b) => a.rate - b.rate);
  }
  return out;
}
