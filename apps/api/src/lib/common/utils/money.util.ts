/**
 * Cross-tenant money aggregation.
 *
 * Outlets bill in their own currency, so any figure that spans more than one
 * outlet is a *set* of totals, not a number. Summing a mixed set produces a
 * value that is not money in any currency -- the platform dashboard was adding
 * INR to USD and labelling the result USD.
 *
 * There is deliberately no conversion here. `Order`/`Payment` carry `fxRate`
 * and `baseAmount` columns for a future blended view, but until a rate
 * provider stamps them at write time the only honest presentation is
 * per-currency buckets.
 */

/** Totals keyed by ISO 4217 code, e.g. `{ INR: 420000, USD: 1830 }`. */
export type MoneyByCurrency = Record<string, number>;

/**
 * Fold `groupBy({ by: ['currency'], _sum: { amount: true } })` output into a
 * currency-keyed map. Prisma returns `Decimal | null`; `Number` handles both,
 * and non-finite results are dropped rather than poisoning the total with NaN.
 */
export function moneyByCurrency(
  rows: Array<{ currency: string; amount: unknown }>,
): MoneyByCurrency {
  const totals: MoneyByCurrency = {};
  for (const row of rows) {
    const value = Number(row.amount ?? 0);
    if (!Number.isFinite(value)) continue;
    totals[row.currency] = (totals[row.currency] ?? 0) + value;
  }
  return totals;
}

/** Merge currency-keyed totals, summing matching codes. */
export function mergeMoney(...parts: MoneyByCurrency[]): MoneyByCurrency {
  const totals: MoneyByCurrency = {};
  for (const part of parts) {
    for (const [currency, value] of Object.entries(part)) {
      totals[currency] = (totals[currency] ?? 0) + value;
    }
  }
  return totals;
}

/**
 * True when every bucket is zero or absent -- i.e. "no revenue", which a UI
 * should render as a single zero rather than as an empty list.
 */
export function isMoneyEmpty(totals: MoneyByCurrency): boolean {
  return Object.values(totals).every((v) => v === 0);
}

/**
 * The single currency these totals are in, or `null` if they span more than
 * one. Lets a caller render the common single-currency case as one figure
 * without pretending mixed data is single-currency.
 */
export function soleCurrency(totals: MoneyByCurrency): string | null {
  const present = Object.keys(totals).filter((c) => totals[c] !== 0);
  return present.length === 1 ? present[0] : null;
}
