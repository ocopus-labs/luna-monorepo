import { taxHeadAmount } from './pricing-tax-calculator';
import {
  evaluateTaxRules,
  matchesTaxRule,
  type TaxRuleLine,
  type TaxRuleOutcome,
  type TaxRuleSet,
} from './pricing-tax-rules';

/**
 * TAX-2: tax-inclusive (MRP) prices. A business (or one item) can price its
 * catalogue with the GST already inside the price, as Indian retail does
 * (the MRP on the tag is "inclusive of all taxes", Legal Metrology (Packaged
 * Commodities) Rules 2011, r.2(m)). The customer then pays exactly the
 * price; the invoice still shows the taxable value and the tax on it.
 *
 * Two problems, both solved here and used by `priceOrder` on the server,
 * the offline reducer and the LAN hub alike (QuickJS: pure, no `Intl`):
 *
 * 1. **Back-calculation with statutory rounding.** CGST and SGST are each
 *    rounded to the paisa on the taxable value (never their sum). The
 *    taxable value is the inclusive amount over (1 + rate): T0 =
 *    round2(G × 100 / (100 + rate)). If a paisa value T near T0 has
 *    T + Σ round2(T × head) = G exactly, it is used (so the invoice also
 *    reconciles head by head). Otherwise the heads are computed on T0 and
 *    the taxable value absorbs the residual: T = G − Σ heads(T0). Either way
 *    taxable + tax = G to the paisa: the customer pays the price, ±0.
 *
 * 2. **The price slab on an inclusive price.** The apparel slab (5% up to
 *    ₹2,500 a piece, 18% above, Notification 9/2025-CT(Rate)) tests the
 *    *value of supply*, which excludes the GST (CGST Act s.15(1)), so it
 *    has to be tested on the back-calculated value, and that value depends
 *    on the rate being decided. The rate is the **fixed point**: rate R is
 *    consistent when the rules, tested on the per-unit value back-calculated
 *    at R, give R. With the slab exactly one rate is consistent, except for
 *    inclusive prices in (₹2,625, ₹2,950] a piece: at 5% the value would be
 *    above ₹2,500 (so not 5%), at 18% below it (so not 18%). There the
 *    rules are tested on the value at the lowest candidate rate, which gives
 *    18%: the lower-rate entry's own condition ("not exceeding ₹2,500")
 *    fails at that price. docs/tax/gst-rate-rules.md §5 has the sources.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

/** T0: the taxable value inside an inclusive amount at `rate`, to the paisa. */
export function taxableFromInclusive(gross: number, rate: number): number {
  const g = round2(Math.max(0, Number(gross) || 0));
  if (!(g > 0)) return 0;
  const r = Number(rate) || 0;
  if (!(r > 0)) return g;
  return round2((g * 100) / (100 + r));
}

export interface InclusiveSplit {
  /** The taxable value reported on the line (taxable + tax = the price). */
  taxableValue: number;
  /** The value each head is computed on (= `taxableValue` unless a residual). */
  taxBase: number;
  /** Σ heads, each rounded on its own. */
  tax: number;
}

/** Paisa offsets tried around T0, nearest first. */
const OFFSETS = [0, -0.01, 0.01, -0.02, 0.02];

/**
 * Split an inclusive amount into taxable value and tax, the heads rounded
 * one by one exactly as `calculateTaxForOrder` rounds them (`headRates`
 * from `taxHeadRates`: CGST + SGST, IGST, VAT…).
 */
export function splitInclusive(
  gross: number,
  headRates: readonly number[],
): InclusiveSplit {
  const g = round2(Math.max(0, Number(gross) || 0));
  const rate = headRates.reduce((s, h) => s + h, 0);
  if (!(g > 0)) return { taxableValue: 0, taxBase: 0, tax: 0 };
  if (!(rate > 0)) return { taxableValue: g, taxBase: g, tax: 0 };
  const taxOn = (base: number) =>
    round2(headRates.reduce((s, h) => s + taxHeadAmount(base, h), 0));
  const t0 = taxableFromInclusive(g, rate);
  for (const d of OFFSETS) {
    const base = round2(t0 + d);
    if (base < 0) continue;
    const tax = taxOn(base);
    if (round2(base + tax) === g) return { taxableValue: base, taxBase: base, tax };
  }
  const tax = taxOn(t0);
  return { taxableValue: round2(g - tax), taxBase: t0, tax };
}

/** One inclusive line as the rules see it: the inclusive amount, not a taxable value. */
export type InclusiveTaxRuleLine = Omit<TaxRuleLine, 'taxableValue'> & {
  /** The line's inclusive amount after its share of discounts and charges. */
  inclusiveValue: number;
};

/**
 * The rate of an inclusive line: the fixed point described above. Candidate
 * rates are those of the rules in force that match the line (any value
 * condition) and the configured rate, lowest first; the first rate whose
 * back-calculated per-unit value the rules rate at that same rate wins.
 * With no consistent rate the rules are tested at the lowest rule rate.
 */
export function evaluateTaxRulesInclusive(
  set: TaxRuleSet,
  line: InclusiveTaxRuleLine,
  supplyDate: string,
): TaxRuleOutcome {
  const { inclusiveValue, ...rest } = line;
  const at = (rate: number): TaxRuleOutcome =>
    evaluateTaxRules(
      set,
      { ...rest, taxableValue: taxableFromInclusive(inclusiveValue, rate) },
      supplyDate,
    );
  const ruleRates = set.rules
    .filter(
      (r) =>
        supplyDate >= r.effectiveFrom &&
        !(r.effectiveTo && supplyDate > r.effectiveTo) &&
        matchesTaxRule(r, rest),
    )
    .map((r) => r.rate);
  if (ruleRates.length === 0) return { rate: line.configuredRate };
  const candidates = [...new Set([...ruleRates, line.configuredRate])].sort(
    (a, b) => a - b,
  );
  for (const rate of candidates) {
    const out = at(rate);
    if (out.rate === rate) return out;
  }
  return at(Math.min(...ruleRates));
}

/** What a bill prints about the tax inside its prices (TAX-2). */
export interface InclusiveTaxSummary {
  /** Σ taxable value of the breakdown (lines and a taxed delivery fee). */
  taxableValue: number;
  /** The tax already inside the line prices. */
  taxIncluded: number;
  /** Tax added on top (tax-exclusive lines of a mixed bill, a taxed fee). */
  taxAdded: number;
}

/**
 * TAX-2: the inclusive summary of an order's pricing JSON, or null when no
 * line price included its tax (a bill then prints exactly as before).
 */
export function inclusiveTaxSummary(pricing: unknown): InclusiveTaxSummary | null {
  if (!pricing || typeof pricing !== 'object') return null;
  const p = pricing as {
    taxInclusive?: unknown;
    taxIncluded?: unknown;
    taxAmount?: unknown;
    taxBreakdown?: { items?: Array<{ taxableValue?: unknown }> } | null;
  };
  if (p.taxInclusive !== true) return null;
  const items = Array.isArray(p.taxBreakdown?.items) ? p.taxBreakdown!.items! : [];
  const taxableValue = round2(items.reduce((s, i) => s + (Number(i.taxableValue) || 0), 0));
  const taxIncluded = round2(Number(p.taxIncluded) || 0);
  const taxAdded = round2(Math.max(0, (Number(p.taxAmount) || 0) - taxIncluded));
  return { taxableValue, taxIncluded, taxAdded };
}
