import type { TaxRegime } from './misc';

/**
 * TAX-1: rate rules (foundations-plan §5). Some rates depend on what is sold
 * and at what price per unit, not just on the item: in India, from 22 Sep
 * 2025, apparel is 5% up to ₹2,500 per piece and 18% above it, on the whole
 * value (Notification 9/2025-CT(Rate)). A rule says "for this HSN (or tax
 * category), with this per-unit taxable value, on these dates, the rate is
 * R". `priceOrder` evaluates the rules per unit **after** the order discount
 * and service charge are allocated to the line, so a discount can move a
 * piece across the slab.
 *
 * Rules ship as versioned, code-defined rule sets per regime (§9 default:
 * system rules in the domain; editable rules later). The per-item override
 * is the item's own HSN and rate: a line whose HSN matches no rule keeps its
 * configured rate, exactly as before TAX-1. Sources and residual doubts:
 * docs/tax/gst-rate-rules.md.
 *
 * Pure: no clock, no I/O, no `Intl` (the LAN hub runs this in QuickJS). The
 * supply date is read at the rule set's statutory UTC offset.
 */

/** What a rule matches on: an HSN prefix (digits) or a tax category id. */
export interface TaxRuleMatch {
  /** Digits; matches when the line's HSN (digits only) starts with it. */
  hsnPrefix?: string;
  /** Matches the line's `taxCategory` exactly. */
  taxCategory?: string;
  /** HSN prefixes carved out of `hsnPrefix` (a longer, more specific code). */
  excludeHsnPrefixes?: readonly string[];
}

export interface TaxRule {
  /** Stable id, recorded on each breakdown line the rule rated. */
  id: string;
  match: TaxRuleMatch;
  /**
   * The per-unit taxable value condition: `lte` = not exceeding, `gt` =
   * exceeding. Absent = any value.
   */
  perUnitTaxable?: { lte?: number; gt?: number };
  /** Percent. */
  rate: number;
  /** First day in force, `YYYY-MM-DD` at the rule set's offset. */
  effectiveFrom: string;
  /** Last day in force (inclusive); absent = open-ended. */
  effectiveTo?: string;
}

export interface TaxRuleSet {
  /** e.g. `in-gst`. */
  id: string;
  /** Bumped on any change to `rules`; orders record the version they used. */
  version: number;
  regime: TaxRegime;
  /** The statutory clock the effective dates are read on (IST = 330). */
  utcOffsetMinutes: number;
  /** First match wins. */
  rules: readonly TaxRule[];
}

/**
 * What an order records about the rules it was priced under, inside its
 * pricing snapshot (`taxContext.taxRules`, stamped by the server when the
 * order is created): the set, its version and the supply instant whose date
 * picks the rules in force. Every re-price reads the same stamp.
 */
export interface TaxRulesStamp {
  set: string;
  version: number;
  /** ISO instant of supply (order creation, or a trusted offline capture). */
  supplyAt: string;
}

/** One line as the rules see it: catalog-agnostic. */
export interface TaxRuleLine {
  /** HSN/SAC (the item's `taxCode`). */
  hsn?: string;
  taxCategory?: string;
  /** The item's own rate (its `customTaxRate`, else the regime default). */
  configuredRate: number;
  /** Units on the line; absent or not positive = one unit (the whole line). */
  quantity?: number;
  /** The line's taxable value after discount and service-charge allocation. */
  taxableValue: number;
}

export interface TaxRuleOutcome {
  rate: number;
  /** The rule that set the rate; absent = the configured rate. */
  ruleId?: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The India apparel / footwear slab from 22 Sep 2025 (Notification 9/2025-CT(Rate)). */
function inrSlab(
  id: string,
  match: TaxRuleMatch,
  threshold: number,
  low: number,
  high: number,
  effectiveFrom: string,
): TaxRule[] {
  return [
    { id: `${id}-lte`, match, perUnitTaxable: { lte: threshold }, rate: low, effectiveFrom },
    { id: `${id}-gt`, match, perUnitTaxable: { gt: threshold }, rate: high, effectiveFrom },
  ];
}

const GST_2_0 = '2025-09-22';

/**
 * India GST, version 1. Notification 9/2025-CT(Rate) (and the matching
 * IT/UTT notifications), Schedule I S. Nos. 388–392 (5%) and Schedule II
 * S. Nos. 197–199, 202–206 (18%), in force from 22 Sep 2025:
 * - Ch. 61 / 62 apparel and clothing accessories: ≤ ₹2,500 per piece 5%,
 *   above 18%.
 * - Ch. 63 other made-up textile articles, sets: same, except 6305 32 00 and
 *   6305 33 00 (packing sacks / FIBCs, 18% whatever the value), 6309 (worn
 *   clothing, 5%) and 6310 (rags, 5%): those keep the item's configured rate.
 * - Ch. 64 footwear (6401–6405): ≤ ₹2,500 per pair 5%, above 18%. 6406
 *   (parts of footwear, 18% whatever the value) keeps the configured rate.
 */
const IN_GST_V1: TaxRuleSet = {
  id: 'in-gst',
  version: 1,
  regime: 'gst_india',
  utcOffsetMinutes: 330,
  rules: [
    ...inrSlab('in-apparel-61', { hsnPrefix: '61' }, 2500, 5, 18, GST_2_0),
    ...inrSlab('in-apparel-62', { hsnPrefix: '62' }, 2500, 5, 18, GST_2_0),
    ...inrSlab(
      'in-madeups-63',
      { hsnPrefix: '63', excludeHsnPrefixes: ['630532', '630533', '6309', '6310'] },
      2500,
      5,
      18,
      GST_2_0,
    ),
    ...['6401', '6402', '6403', '6404', '6405'].flatMap((h) =>
      inrSlab(`in-footwear-${h}`, { hsnPrefix: h }, 2500, 5, 18, GST_2_0),
    ),
  ],
};

/** Every version of every rule set, oldest first. Never edit a published version: add one. */
export const TAX_RULE_SETS: Readonly<Record<string, readonly TaxRuleSet[]>> = {
  'in-gst': [IN_GST_V1],
};

const SET_BY_REGIME: Partial<Record<TaxRegime, string>> = {
  gst_india: 'in-gst',
};

/** The current rule set of a regime, or null when the regime has none. */
export function currentTaxRuleSet(
  regime: TaxRegime | undefined | null,
): TaxRuleSet | null {
  const id = regime ? SET_BY_REGIME[regime] : undefined;
  const versions = id ? TAX_RULE_SETS[id] : undefined;
  return versions?.length ? versions[versions.length - 1]! : null;
}

/**
 * The rule set a stamp names: its exact version, else (a version this code
 * doesn't know, e.g. stamped by a newer server) the latest known one of that
 * set. Null for an unknown set.
 */
export function taxRuleSetFor(
  stamp: Pick<TaxRulesStamp, 'set' | 'version'> | undefined | null,
): TaxRuleSet | null {
  const versions = stamp ? TAX_RULE_SETS[stamp.set] : undefined;
  if (!versions?.length) return null;
  return (
    versions.find((s) => s.version === stamp!.version) ??
    versions[versions.length - 1]!
  );
}

/**
 * `YYYY-MM-DD` of `at` on the rule set's statutory clock, or null when `at`
 * isn't a valid instant.
 */
export function taxRuleSupplyDate(
  set: Pick<TaxRuleSet, 'utcOffsetMinutes'>,
  at: string | Date,
): string | null {
  const ms = (at instanceof Date ? at : new Date(at)).getTime();
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + set.utcOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

const digits = (s: string | undefined) => (s ?? '').replace(/\D/g, '');

/** Whether a rule's match (HSN prefix or category) covers the line, whatever its value. */
export function matchesTaxRule(
  rule: TaxRule,
  line: Pick<TaxRuleLine, 'hsn' | 'taxCategory'>,
): boolean {
  const m = rule.match;
  if (m.hsnPrefix) {
    const hsn = digits(line.hsn);
    if (!hsn.startsWith(m.hsnPrefix)) return false;
    if (m.excludeHsnPrefixes?.some((x) => hsn.startsWith(x))) return false;
    return true;
  }
  if (m.taxCategory) return !!line.taxCategory && line.taxCategory === m.taxCategory;
  return false;
}

/**
 * The per-unit taxable value the slab is tested on: the line's taxable value
 * (after its share of the order discount and service charge) over its units,
 * to the paisa. Units of one line are priced alike, so they share one rate.
 */
export function perUnitTaxableValue(line: Pick<TaxRuleLine, 'quantity' | 'taxableValue'>): number {
  const q = Number(line.quantity);
  const units = Number.isFinite(q) && q > 0 ? q : 1;
  return round2((Number(line.taxableValue) || 0) / units);
}

/**
 * The rate of one line on `supplyDate` (`YYYY-MM-DD`): the first rule in
 * force whose match and per-unit condition hold, else the configured rate.
 */
export function evaluateTaxRules(
  set: TaxRuleSet,
  line: TaxRuleLine,
  supplyDate: string,
): TaxRuleOutcome {
  const unit = perUnitTaxableValue(line);
  for (const rule of set.rules) {
    if (supplyDate < rule.effectiveFrom) continue;
    if (rule.effectiveTo && supplyDate > rule.effectiveTo) continue;
    if (!matchesTaxRule(rule, line)) continue;
    const cond = rule.perUnitTaxable;
    if (cond?.lte !== undefined && !(unit <= cond.lte)) continue;
    if (cond?.gt !== undefined && !(unit > cond.gt)) continue;
    return { rate: rule.rate, ruleId: rule.id };
  }
  return { rate: line.configuredRate };
}

/**
 * CQ-6A: a price slab, as the people who meet it read it ("5% up to ₹2,500
 * a piece, 18% above"): the pair of rules of one set that share a match and
 * split it at one per-unit taxable value.
 */
export interface TaxPriceSlab {
  /** The per-unit taxable value the slab turns on (₹2,500). */
  threshold: number;
  /** Percent at or below the threshold. */
  lowRate: number;
  /** Percent above it. */
  highRate: number;
  /** The rule set's currency symbol (`₹`), for the words. */
  currencySymbol: string;
}

/** CQ-6A: which side of its slab a recorded rule (`taxBreakdown.items[].taxRule`) charged. */
export interface TaxRuleExplanation {
  ruleId: string;
  /** `lte` = at or below the threshold (the low rate), `gt` = above it. */
  side: 'lte' | 'gt';
  /** The rate the rule set. */
  rate: number;
  slab: TaxPriceSlab;
}

const CURRENCY_SYMBOL: Partial<Record<TaxRegime, string>> = { gst_india: '₹' };

const sameMatch = (a: TaxRuleMatch, b: TaxRuleMatch) =>
  a.hsnPrefix === b.hsnPrefix &&
  a.taxCategory === b.taxCategory &&
  (a.excludeHsnPrefixes ?? []).join() === (b.excludeHsnPrefixes ?? []).join();

/** The slab a rule is one side of, or null (a rule with no price condition). */
function slabOf(set: TaxRuleSet, rule: TaxRule): TaxPriceSlab | null {
  const cond = rule.perUnitTaxable;
  const threshold = cond?.lte ?? cond?.gt;
  if (threshold === undefined) return null;
  const isLow = cond?.lte !== undefined;
  const other = set.rules.find(
    (r) =>
      r !== rule &&
      sameMatch(r.match, rule.match) &&
      r.effectiveFrom === rule.effectiveFrom &&
      (isLow ? r.perUnitTaxable?.gt : r.perUnitTaxable?.lte) === threshold,
  );
  if (!other) return null;
  const [low, high] = isLow ? [rule, other] : [other, rule];
  return {
    threshold,
    lowRate: low.rate,
    highRate: high.rate,
    currencySymbol: CURRENCY_SYMBOL[set.regime] ?? '',
  };
}

/**
 * CQ-6A: what a recorded rule id means, for the product page, the till and
 * the invoice line. Looks in `set` when given, else in every known version
 * (newest first): ids are stable across versions. Null for an unknown id or
 * a rule that isn't one side of a price slab. Never changes a rate.
 */
export function explainTaxRule(
  ruleId: string | null | undefined,
  set?: TaxRuleSet | null,
): TaxRuleExplanation | null {
  if (!ruleId) return null;
  const sets = set ? [set] : Object.values(TAX_RULE_SETS).flatMap((v) => [...v].reverse());
  for (const s of sets) {
    const rule = s.rules.find((r) => r.id === ruleId);
    if (!rule) continue;
    const slab = slabOf(s, rule);
    if (!slab) return null;
    return {
      ruleId,
      side: rule.perUnitTaxable?.lte !== undefined ? 'lte' : 'gt',
      rate: rule.rate,
      slab,
    };
  }
  return null;
}

/**
 * CQ-6A: the price slab that rates an item with this HSN / tax category on
 * `supplyDate`, or null (its configured rate applies whatever the price).
 */
export function taxPriceSlabFor(
  set: TaxRuleSet | null | undefined,
  line: Pick<TaxRuleLine, 'hsn' | 'taxCategory'>,
  supplyDate: string,
): TaxPriceSlab | null {
  if (!set) return null;
  const rule = set.rules.find(
    (r) =>
      supplyDate >= r.effectiveFrom &&
      !(r.effectiveTo && supplyDate > r.effectiveTo) &&
      matchesTaxRule(r, line),
  );
  return rule ? slabOf(set, rule) : null;
}

/**
 * CQ-6A (PD-11): the tax-inclusive prices a piece where neither slab rate is
 * self-consistent, `(threshold × (1 + low), threshold × (1 + high)]`: ₹2,625
 * to ₹2,950 for the apparel slab. `evaluateTaxRulesInclusive` charges the
 * high rate there by design; the product page warns about it.
 */
export function inclusiveSlabBand(slab: TaxPriceSlab): { above: number; upTo: number } {
  return {
    above: round2((slab.threshold * (100 + slab.lowRate)) / 100),
    upTo: round2((slab.threshold * (100 + slab.highRate)) / 100),
  };
}

/** CQ-6A: whether a tax-inclusive per-piece price falls in that band. */
export function inInclusiveSlabBand(inclusivePrice: number, slab: TaxPriceSlab): boolean {
  const p = round2(Number(inclusivePrice) || 0);
  const band = inclusiveSlabBand(slab);
  return p > band.above && p <= band.upTo;
}

/**
 * An amount for the slab's words, Indian digit grouping (`2,500`,
 * `1,25,000`), paise only when there are any. No `Intl` (QuickJS).
 */
export function formatSlabAmount(amount: number, currencySymbol = ''): string {
  const n = round2(Math.abs(Number(amount) || 0));
  const [whole, frac] = n.toFixed(2).split('.') as [string, string];
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${currencySymbol}${grouped}${frac === '00' ? '' : `.${frac}`}`;
}

/**
 * CQ-6A: the invoice line's reason for its rate, English (the bill's body is
 * English, i18n decision D1): `price above ₹2,500` / `price up to ₹2,500`.
 * Null when the line wasn't rated by a price slab.
 */
export function taxRuleInvoiceNote(ruleId: string | null | undefined): string | null {
  const e = explainTaxRule(ruleId);
  if (!e) return null;
  const amount = formatSlabAmount(e.slab.threshold, e.slab.currencySymbol);
  return e.side === 'gt' ? `price above ${amount}` : `price up to ${amount}`;
}
