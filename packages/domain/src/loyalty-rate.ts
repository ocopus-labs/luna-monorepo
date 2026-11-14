/**
 * CQ-26 (CE-13): what a loyalty programme gives back, as a share of what the
 * customer spends, from its two numbers: points earned per unit of money
 * spent × the money one point is worth. 0.1 point per ₹1 at ₹1 a point is
 * 10% back. Tiers multiply the earn on top of this base rate.
 */

/** Above this share back the settings page warns (most cafés give 1–5%). */
export const LOYALTY_RETURN_WARN_PCT = 5;

/**
 * The base share back in percent (rounded to two places), or null when
 * either number isn't a finite, non-negative value.
 */
export function loyaltyReturnPct(
  pointsPerUnit: number,
  redemptionRate: number,
): number | null {
  if (!Number.isFinite(pointsPerUnit) || !Number.isFinite(redemptionRate)) {
    return null;
  }
  if (pointsPerUnit < 0 || redemptionRate < 0) return null;
  return Math.round(pointsPerUnit * redemptionRate * 100 * 100) / 100;
}

/** The rate is above the warning line (strictly more than 5%). */
export function loyaltyReturnHigh(pct: number | null): boolean {
  return pct !== null && pct > LOYALTY_RETURN_WARN_PCT;
}
