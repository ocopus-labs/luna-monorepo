import type { TaxRegime } from './misc';
import type { TaxBreakdown, TaxSettings } from './pricing-tax-types';
import { DEFAULT_TAX_SETTINGS } from './pricing-tax-types';
import { calculateTaxForOrder, taxHeadRates } from './pricing-tax-calculator';
import {
  evaluateTaxRulesInclusive,
  splitInclusive,
  type InclusiveSplit,
} from './pricing-tax-inclusive';
import { ORDER_TYPES, fulfilmentOf } from './orders';
import {
  lineDiscountAmount,
  normalizeLineDiscount,
  type LineDiscount,
} from './pricing-line-discount';
import {
  promotionHints,
  promotionSnapshot,
  resolvePromotions,
  withLinePromotions,
  type AppliedPromotion,
  type PromotedLine,
  type LinePromotion,
  type PromotionHint,
  type PromotionRule,
} from './pricing-promotions';
import {
  currentTaxRuleSet,
  evaluateTaxRules,
  taxRuleSetFor,
  taxRuleSupplyDate,
  type TaxRuleSet,
  type TaxRulesStamp,
} from './pricing-tax-rules';

/**
 * One pricing routine for POS, online and QR orders, at creation and on every
 * re-price (items added / removed / cancelled, discount, split, merge).
 *
 * Order of operations (GST: tax on the value actually charged):
 *   1. subtotal              = Σ line amounts (RX-21: each less what the
 *                              schemes took off it, `pricing-promotions.ts`;
 *                              RX-20: then less its own line discount,
 *                              `pricing-line-discount.ts`)
 *   2. discount              ≤ subtotal (percentage capped at 100)
 *   3. discounted subtotal   = subtotal − discount − points redeemed (the
 *                              loyalty redemption is a second discount line,
 *                              after the coupon/manual one, D6)
 *   4. service charge        = rate % × discounted subtotal (or a flat amount)
 *   5. taxable value         = discounted subtotal + service charge
 *   6. tax                   = per line, at each line's own rate, on its share
 *                              of the taxable value (discount and service
 *                              charge allocated pro-rata to line amounts)
 *   7. total                 = taxable value + tax  (never below 0)
 *                              + delivery fee (from the matched delivery zone
 *                              or band, BE-24; outside the items' taxable value)
 *   8. delivery fee GST      = with `deliveryFeeTaxed` (CX5, plan §4.13): the
 *                              business's own delivery is part of a composite
 *                              supply whose principal supply is the restaurant
 *                              service (CGST Act s.2(30), s.8(a)), so the fee
 *                              is taxed at the principal supply's rate (the
 *                              rate carrying the largest share of the taxable
 *                              value). It is one more line of the tax
 *                              breakdown (`itemId: 'delivery-fee'`), inside
 *                              `taxAmount`, and reported as `deliveryFeeTax`.
 *
 * Every line carries its own `taxRate` / `taxCode`, and the pricing carries a
 * `taxContext` (regime, region, place of supply), so a re-price rebuilds the
 * per-line breakdown and the CGST/SGST/IGST split instead of a blended rate.
 *
 * TAX-1 (rate rules, `pricing-tax-rules.ts`): under a regime with a rule set
 * (India GST), step 6 first re-rates each line from the rules in force on the
 * supply date, tested on the line's **per-unit** taxable value (after its
 * share of the discount and service charge), so a discount can move a piece
 * across a price slab. A line that matches no rule keeps its own `taxRate`.
 * The supply instant is the order's stamp (`taxContext.taxRules`, set by the
 * server at creation), else `supplyAt` (a device's capture time); with
 * neither, no rule is read and pricing is exactly as before TAX-1.
 *
 * TAX-2 (tax-inclusive / MRP prices, `pricing-tax-inclusive.ts`): a line
 * whose price includes the tax (`taxInclusive`, else the context's
 * `pricesIncludeTax`) goes through steps 1–5 on its inclusive amount, so a
 * discount comes off the price the customer sees. At step 6 its rate is
 * the rules' fixed point on the back-calculated per-unit value, and the
 * amount is split into taxable value + tax with CGST/SGST still rounded one
 * by one; the taxable value absorbs any paisa residual, so the line costs
 * exactly its inclusive amount. Tax-inclusive applies only under a tax
 * regime (never a flat rate, never s.9(5)). An order with no inclusive line
 * prices byte-for-byte as before TAX-2.
 */

export interface PricingLine {
  id: string;
  name: string;
  amount: number;
  /** Percent: the item's configured rate (rules may re-rate it, TAX-1). */
  taxRate: number;
  /** HSN/SAC. */
  taxCode?: string;
  /** TAX-1: units on the line, for per-unit rate rules. Absent = one unit. */
  quantity?: number;
  /** TAX-1: the item's tax category, for category rules. */
  taxCategory?: string;
  /**
   * TAX-2: the price includes the tax (`true`) or not (`false`). Absent =
   * the tax context's `pricesIncludeTax`.
   */
  taxInclusive?: boolean;
  /**
   * RX-20: a discount on this line alone, taken off `amount` before the
   * order discount, the points, the service charge and the tax
   * (`pricing-line-discount.ts`). Absent = none.
   */
  lineDiscount?: LineDiscount;
  /**
   * RX-21: what a scheme matches the line by (`pricing-promotions.ts`).
   * Never priced on their own.
   */
  menuItemId?: string;
  categoryId?: string;
  variantId?: string;
  /**
   * RX-70: no scheme applies to the line or counts it (an estimate's
   * hand-typed line, which is not on the catalog). Absent = schemes may.
   */
  noSchemes?: boolean;
}

export interface TaxContext {
  /** `regime`: the business's tax regime (per-line breakdown); `flat`: one rate. */
  mode: 'regime' | 'flat';
  regime?: TaxRegime;
  regionCode?: string;
  /** Customer / supply region, for the intra- vs inter-state split. */
  placeOfSupply?: string;
  /**
   * AG-02: `ecom_9_5` on an app (Swiggy/Zomato) order, set by the server from
   * `orderTaxRegimeFor`: the e-commerce operator pays the GST under s.9(5),
   * so no line carries output tax (rate 0, HSN/SAC kept) and the order has
   * no tax at all, on every re-price. Absent = regular. **CA to confirm.**
   */
  orderTaxRegime?: 'ecom_9_5';
  /**
   * TAX-1: the rate-rule set, its version and the supply instant this order
   * is priced under, stamped once at creation (`withTaxRules`) so every
   * re-price reads the same rules. Absent on orders created before TAX-1 and
   * on device-made orders (they pass `supplyAt` instead).
   */
  taxRules?: TaxRulesStamp;
  /**
   * TAX-2: the business prices its items with the tax included (Settings ›
   * Tax). Stamped at creation like the rest of the context, so a later
   * change of the setting never re-prices an open order. Lines may override
   * it (`taxInclusive`). Absent = prices exclude the tax.
   */
  pricesIncludeTax?: true;
}

/** Whether the order's GST is paid by the e-commerce operator (s.9(5)). */
export function operatorPaysTax(
  context: TaxContext | undefined | null,
): boolean {
  return context?.orderTaxRegime === 'ecom_9_5';
}

export interface PricingDiscount {
  type: 'percentage' | 'fixed';
  value: number;
}

export interface PricingInput {
  lines: PricingLine[];
  discount?: PricingDiscount;
  /**
   * Money paid with loyalty points, taken off after `discount` and before
   * service charge and tax; clamped to what is left of the subtotal.
   */
  pointsValue?: number;
  /** Percent of the discounted subtotal; wins over `flatServiceCharge`. */
  serviceChargeRate?: number;
  flatServiceCharge?: number;
  /**
   * QA P0-4: the order's type. When given, the service charge applies only
   * to the types in `SERVICE_CHARGE_ORDER_TYPES` (dine-in): a takeaway,
   * online or delivery order prices with none, whatever rate is passed.
   * Absent (or null) = the rate as passed (a re-price keeps what the order was
   * created with).
   */
  orderType?: string | null;
  /** Delivery fee from the matched zone (BE-24), added after tax. */
  deliveryFee?: number;
  /**
   * CX5 (plan §4.13): tax the delivery fee at the principal supply's rate.
   * Stored on the pricing (`deliveryFeeTaxed`) so every re-price keeps it.
   * Never under s.9(5) (the operator pays the GST).
   */
  deliveryFeeTaxed?: boolean;
  /**
   * TAX-1: the supply instant (ISO) for the rate rules when the tax context
   * carries no `taxRules` stamp (a device prices its own order from its
   * capture time). Ignored when the context is stamped.
   */
  supplyAt?: string;
  /**
   * RX-21: the schemes to apply (`resolvePromotions`): at creation the ones
   * running at the sale, on a re-price the ones the order applied
   * (`PricedOrder.promotions`). They come off each line before its own
   * discount and everything after it. Absent/empty = none.
   */
  promotions?: readonly PromotionRule[] | null;
  tax: TaxContext;
}

/** TAX-1: the rate rules that re-rated at least one line of a pricing. */
export interface AppliedTaxRules {
  set: string;
  version: number;
  /** `YYYY-MM-DD` on the rule set's statutory clock. */
  supplyDate: string;
}

export interface PricedOrder {
  /**
   * Σ line amounts. RX-20: net of the line discounts (Σ gross lines −
   * `lineDiscountAmount`), so `total` = subtotal − discounts + service
   * charge + tax still holds.
   */
  subtotal: number;
  /**
   * RX-20: Σ line discounts (absent when no line has one). The gross
   * subtotal is `subtotal + lineDiscountAmount`.
   */
  lineDiscountAmount?: number;
  /**
   * RX-21: Σ what schemes took off (absent when none). The gross subtotal is
   * `subtotal + lineDiscountAmount + promotionAmount`.
   */
  promotionAmount?: number;
  /** RX-21: the schemes that applied (rule + amount). */
  promotions?: AppliedPromotion[];
  /**
   * RX-21: every scheme the order is priced under (the ones running when it
   * was rung up, windows dropped), present whenever any was: what every
   * re-price applies again, so a line added later or a set made whole again
   * gets its scheme, and a set broken by a void loses it.
   */
  promotionRules?: PromotionRule[];
  /** RX-21: by line id, what schemes took off that line. */
  promotionLines?: Record<string, LinePromotion>;
  discountType?: 'percentage' | 'fixed';
  discountValue?: number;
  discountAmount: number;
  /** Points redeemed, in money (0 / absent when none). */
  pointsDiscount?: number;
  serviceCharge: number;
  serviceChargeRate?: number;
  /** Effective rate on the taxable value (display only). */
  taxRate: number;
  taxAmount: number;
  /** The delivery fee charged (absent when none). */
  deliveryFee?: number;
  total: number;
  taxBreakdown?: TaxBreakdown;
  taxContext: TaxContext;
  /** CX5: the fee is taxed (carried so a re-price keeps taxing it). */
  deliveryFeeTaxed?: true;
  /** CX5: GST on the delivery fee (inside `taxAmount`). */
  deliveryFeeTax?: number;
  /** CX5: the rate the fee was taxed at, percent. */
  deliveryFeeTaxRate?: number;
  /**
   * TAX-1: present when a rate rule set at least one line's rate; those
   * lines name the rule (`taxBreakdown.items[].taxRule`).
   */
  taxRules?: AppliedTaxRules;
  /**
   * TAX-2: at least one line's price included its tax. `taxAmount` is still
   * all the tax on the order; `taxIncluded` is the part already inside the
   * line prices (so `total` = subtotal − discounts + service charge +
   * (taxAmount − taxIncluded) + delivery fee). Absent on every order priced
   * tax-exclusive.
   */
  taxInclusive?: true;
  taxIncluded?: number;
}

/** The breakdown line id of the taxed delivery fee (CX5). */
export const DELIVERY_FEE_TAX_LINE_ID = 'delivery-fee';

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * QA P0-4: the order types that carry the business's service charge. Every
 * dine-in order (POS and QR table) does; takeaway, online, delivery and
 * counter never do. ORD-1: `service` (an appointment's checkout) does,
 * because appointment checkouts were `dine_in` before ORD-1 and their money
 * must not change. Read from the fulfilment profile (`ORDER_TYPE_FULFILMENT`)
 * by `priceOrder` on the server (POS, QR, online) and on the device (offline
 * reducer, LAN hub), so both always agree.
 */
export const SERVICE_CHARGE_ORDER_TYPES: readonly string[] = ORDER_TYPES.filter(
  (t) => fulfilmentOf(t).serviceCharge,
);

/** Whether an order of this type carries the service charge (QA P0-4). */
export function serviceChargeApplies(
  orderType: string | null | undefined,
): boolean {
  return !!orderType && SERVICE_CHARGE_ORDER_TYPES.includes(orderType);
}

/** Split `amount` across lines pro-rata to `weights`, exact to the paisa. */
function allocate(amount: number, weights: number[]): number[] {
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  if (!(totalWeight > 0) || amount === 0) return weights.map(() => 0);
  const shares = weights.map((w) => round2((amount * w) / totalWeight));
  const drift = round2(amount - shares.reduce((s, v) => s + v, 0));
  if (drift !== 0) {
    let last = weights.length - 1;
    while (last > 0 && !(weights[last] > 0)) last -= 1;
    shares[last] = round2(shares[last] + drift);
  }
  return shares;
}

/**
 * The principal supply's rate (CX5, plan §4.13): lines grouped by rate, the
 * group with the largest taxable value wins (a tie goes to the higher rate);
 * its first line's tax code rides along. Pre-discount amounts break a cart
 * discounted to nothing. Null when there are no lines.
 */
export function principalSupplyRate(
  lines: readonly PricingLine[],
  taxable: readonly number[],
): { taxRate: number; taxCode?: string } | null {
  if (lines.length === 0) return null;
  const weights = taxable.some((v) => v > 0)
    ? taxable
    : lines.map((l) => Math.max(0, l.amount));
  const groups = new Map<number, { value: number; taxCode?: string }>();
  lines.forEach((l, i) => {
    const rate = Number(l.taxRate) || 0;
    const g = groups.get(rate);
    if (g) g.value += weights[i] ?? 0;
    else groups.set(rate, { value: weights[i] ?? 0, taxCode: l.taxCode });
  });
  let best: { rate: number; value: number; taxCode?: string } | null = null;
  for (const [rate, g] of groups) {
    if (
      !best ||
      g.value > best.value + 1e-9 ||
      (Math.abs(g.value - best.value) <= 1e-9 && rate > best.rate)
    ) {
      best = { rate, value: g.value, taxCode: g.taxCode };
    }
  }
  return best
    ? { taxRate: best.rate, ...(best.taxCode && { taxCode: best.taxCode }) }
    : null;
}

export function priceOrder(input: PricingInput): PricedOrder {
  const lines = input.lines;
  // RX-21: schemes first (price rules), on the gross lines.
  const schemes = input.promotions?.length
    ? resolvePromotions(
        lines.map((l) => ({
          id: l.id,
          amount: l.amount,
          ...(typeof l.quantity === 'number' && { quantity: l.quantity }),
          ...(l.menuItemId && { menuItemId: l.menuItemId }),
          ...(l.categoryId && { categoryId: l.categoryId }),
          ...(l.variantId && { variantId: l.variantId }),
          ...(l.noSchemes && { noSchemes: true }),
        })),
        input.promotions,
      )
    : null;
  const schemeOff = lines.map((_, i) => schemes?.lines[i]?.amount ?? 0);
  // RX-20: each line on its amount net of its own discount (RX-21: taken on
  // what the schemes left), so everything below (order discount, points,
  // service charge, TAX-1 per-unit slab, TAX-2 back-calculation) works on
  // what the line is actually sold for.
  const lineOff = lines.map((l, i) =>
    l.lineDiscount
      ? lineDiscountAmount(round2(Math.max(0, l.amount) - schemeOff[i]!), l.lineDiscount)
      : 0,
  );
  const lineDiscountTotal = round2(lineOff.reduce((s, a) => s + a, 0));
  const amounts = lines.map((l, i) =>
    schemeOff[i]! > 0
      ? round2(Math.max(0, l.amount) - schemeOff[i]! - lineOff[i]!)
      : round2(Math.max(0, l.amount) - lineOff[i]!),
  );
  const subtotal = round2(amounts.reduce((s, a) => s + a, 0));

  let discountAmount = 0;
  if (input.discount) {
    const value = Math.max(0, Number(input.discount.value) || 0);
    discountAmount =
      input.discount.type === 'percentage'
        ? (subtotal * Math.min(100, value)) / 100
        : value;
    discountAmount = round2(Math.min(Math.max(0, discountAmount), subtotal));
  }
  const pointsDiscount = round2(
    Math.min(
      Math.max(0, Number(input.pointsValue) || 0),
      round2(subtotal - discountAmount),
    ),
  );
  const discounted = round2(subtotal - discountAmount - pointsDiscount);

  const charged =
    input.orderType == null || serviceChargeApplies(input.orderType);
  const serviceChargeRate = charged ? input.serviceChargeRate : undefined;
  const serviceCharge = !charged
    ? 0
    : serviceChargeRate != null
      ? round2((discounted * serviceChargeRate) / 100)
      : round2(Math.max(0, input.flatServiceCharge || 0));

  // Each line's taxable value: its share of the discounted subtotal plus its
  // share of the service charge.
  const discountShares = allocate(
    round2(discountAmount + pointsDiscount),
    amounts,
  );
  const chargeShares = allocate(serviceCharge, amounts);
  const taxable = amounts.map((a, i) =>
    round2(a - discountShares[i] + chargeShares[i]),
  );
  const taxableTotal = round2(discounted + serviceCharge);

  // TAX-1: re-rate lines from the rules in force on the supply date, per unit
  // after allocation. `rated` replaces `lines` for every rate decision below.
  const rules = activeTaxRules(input);
  const ruleIds: (string | undefined)[] = lines.map(() => undefined);
  const rated: PricingLine[] = rules
    ? lines.map((l, i) => {
        // TAX-2: an inclusive line is rated on its back-calculated value below.
        if (
          !operatorPaysTax(input.tax) &&
          (l.taxInclusive ?? input.tax.pricesIncludeTax === true) === true
        )
          return l;
        const out = evaluateTaxRules(
          rules.set,
          {
            hsn: l.taxCode,
            taxCategory: l.taxCategory,
            configuredRate: l.taxRate,
            quantity: l.quantity,
            taxableValue: taxable[i]!,
          },
          rules.supplyDate,
        );
        if (!out.ruleId) return l;
        ruleIds[i] = out.ruleId;
        return { ...l, taxRate: out.rate };
      })
    : lines;
  // TAX-2: inclusive lines. Their allocated amount (`taxable[i]` so far) is
  // the inclusive price after discounts; the rules' fixed point picks the
  // rate and the split gives the taxable value the rest of the pricing uses.
  const inclusiveOn =
    !operatorPaysTax(input.tax) &&
    input.tax.mode === 'regime' &&
    !!input.tax.regime;
  const inclusive = lines.map(
    (l) =>
      inclusiveOn &&
      (l.taxInclusive ?? input.tax.pricesIncludeTax === true) === true,
  );
  const anyInclusive = inclusive.some(Boolean);
  const headSettings = {
    regime: input.tax.regime!,
    regionCode: input.tax.regionCode ?? '',
  };
  const splits: (InclusiveSplit | undefined)[] = lines.map(() => undefined);
  if (anyInclusive) {
    lines.forEach((l, i) => {
      if (!inclusive[i]) return;
      let rate = l.taxRate;
      if (rules) {
        const out = evaluateTaxRulesInclusive(
          rules.set,
          {
            hsn: l.taxCode,
            taxCategory: l.taxCategory,
            configuredRate: l.taxRate,
            quantity: l.quantity,
            inclusiveValue: taxable[i]!,
          },
          rules.supplyDate,
        );
        ruleIds[i] = out.ruleId;
        rated[i] = out.ruleId ? { ...l, taxRate: out.rate } : l;
        rate = out.rate;
      }
      splits[i] = splitInclusive(
        taxable[i]!,
        taxHeadRates(headSettings, input.tax.placeOfSupply, Number(rate) || 0),
      );
    });
  }
  // Taxable values net of tax: inclusive lines back-calculated.
  const net = anyInclusive
    ? taxable.map((v, i) => splits[i]?.taxableValue ?? v)
    : taxable;
  const anyRuled = ruleIds.some((r) => r !== undefined);

  const deliveryFee = round2(Math.max(0, Number(input.deliveryFee) || 0));
  // CX5: the fee as one more taxed line at the principal supply's rate.
  const feeRate =
    input.deliveryFeeTaxed === true && !operatorPaysTax(input.tax)
      ? principalSupplyRate(rated, net)
      : null;
  const taxFee = feeRate !== null && deliveryFee > 0 && feeRate.taxRate > 0;
  let deliveryFeeTax = 0;

  let taxAmount: number;
  let taxBreakdown: TaxBreakdown | undefined;
  if (operatorPaysTax(input.tax)) {
    // s.9(5): the operator pays the GST on this supply; the restaurant
    // charges none, so there is no breakdown and nothing to split.
    taxAmount = 0;
  } else if (input.tax.mode === 'regime' && input.tax.regime) {
    const settings: TaxSettings = {
      ...DEFAULT_TAX_SETTINGS,
      enabled: true,
      regime: input.tax.regime,
      regionCode: input.tax.regionCode ?? '',
    };
    taxBreakdown = calculateTaxForOrder(
      [
        ...rated.map((l, i) => {
          const split = splits[i];
          return {
            id: l.id,
            name: l.name,
            taxCode: l.taxCode,
            customTaxRate: l.taxRate,
            taxableValue: net[i],
            ...(split && {
              taxInclusive: true,
              ...(split.taxBase !== split.taxableValue && {
                taxBase: split.taxBase,
              }),
            }),
          };
        }),
        ...(taxFee
          ? [
              {
                id: DELIVERY_FEE_TAX_LINE_ID,
                name: 'Delivery charge',
                taxCode: feeRate!.taxCode,
                customTaxRate: feeRate!.taxRate,
                taxableValue: deliveryFee,
              },
            ]
          : []),
      ],
      settings,
      input.tax.placeOfSupply,
    );
    taxAmount = round2(taxBreakdown.totalTax);
    if (anyRuled) {
      // The breakdown keeps the lines' order; the fee line comes last.
      taxBreakdown.items.forEach((item, i) => {
        const ruleId = i < lines.length ? ruleIds[i] : undefined;
        if (ruleId) item.taxRule = ruleId;
      });
    }
    if (taxFee) {
      const line = taxBreakdown.items.find(
        (i) => i.itemId === DELIVERY_FEE_TAX_LINE_ID,
      );
      deliveryFeeTax = round2(line?.totalTax ?? 0);
    }
  } else {
    if (taxFee) deliveryFeeTax = round2((deliveryFee * feeRate!.taxRate) / 100);
    taxAmount = round2(
      rated.reduce((s, l, i) => s + (taxable[i] * (l.taxRate || 0)) / 100, 0) +
        deliveryFeeTax,
    );
  }

  // TAX-2: with inclusive lines the taxable total is the back-calculated
  // values' sum (each inclusive line's value + tax is its inclusive amount).
  const taxedTotal = anyInclusive
    ? round2(net.reduce((s, v) => s + v, 0))
    : taxableTotal;
  const taxIncluded = anyInclusive
    ? round2(
        (taxBreakdown?.items ?? []).reduce(
          (s, item, i) => s + (i < lines.length && inclusive[i] ? item.totalTax : 0),
          0,
        ),
      )
    : 0;
  const total = round2(Math.max(0, taxedTotal + taxAmount) + deliveryFee);
  // Display only: the effective rate over everything that was taxed.
  const taxedBase = taxedTotal + (taxFee ? deliveryFee : 0);
  const taxRate =
    taxedBase > 0 ? Math.round((taxAmount / taxedBase) * 10000) / 100 : 0;

  return {
    subtotal,
    ...(lineDiscountTotal > 0 && { lineDiscountAmount: lineDiscountTotal }),
    ...(input.promotions?.length && {
      promotionRules: input.promotions.map(promotionSnapshot),
    }),
    ...(schemes &&
      schemes.total > 0 && {
        promotionAmount: schemes.total,
        promotions: schemes.applied,
        promotionLines: Object.fromEntries(
          lines.flatMap((l, i) => (schemes.lines[i] ? [[l.id, schemes.lines[i]!]] : [])),
        ),
      }),
    ...(input.discount && {
      discountType: input.discount.type,
      discountValue: input.discount.value,
    }),
    discountAmount,
    ...(pointsDiscount > 0 && { pointsDiscount }),
    serviceCharge,
    ...(serviceChargeRate != null && { serviceChargeRate }),
    taxRate,
    taxAmount,
    ...(deliveryFee > 0 && { deliveryFee }),
    total,
    ...(taxBreakdown && { taxBreakdown }),
    taxContext: input.tax,
    ...(input.deliveryFeeTaxed === true && {
      deliveryFeeTaxed: true as const,
      deliveryFeeTax,
      deliveryFeeTaxRate: taxFee ? feeRate!.taxRate : 0,
    }),
    ...(anyRuled &&
      rules && {
        taxRules: {
          set: rules.set.id,
          version: rules.set.version,
          supplyDate: rules.supplyDate,
        },
      }),
    ...(anyInclusive && { taxInclusive: true as const, taxIncluded }),
  };
}

/**
 * TAX-1: the rule set and supply date for this pricing, or null (no rules).
 * Rules apply only under the regime their set is for, never under s.9(5)
 * (no output tax) or a flat rate. The context's stamp wins over `supplyAt`.
 */
function activeTaxRules(
  input: PricingInput,
): { set: TaxRuleSet; supplyDate: string } | null {
  const tax = input.tax;
  if (operatorPaysTax(tax) || tax.mode !== 'regime' || !tax.regime) return null;
  const stamp = tax.taxRules;
  const set = stamp ? taxRuleSetFor(stamp) : currentTaxRuleSet(tax.regime);
  const at = stamp ? stamp.supplyAt : input.supplyAt;
  if (!set || set.regime !== tax.regime || !at) return null;
  const supplyDate = taxRuleSupplyDate(set, at);
  return supplyDate ? { set, supplyDate } : null;
}

/**
 * TAX-1: stamp a new order's tax context with the current rule set of its
 * regime and the supply instant, so every re-price reads the same rules.
 * Unchanged when there is nothing to stamp: a flat rate, s.9(5), a regime
 * with no rule set, or a context already stamped (an order keeps its stamp).
 */
export function withTaxRules(
  context: TaxContext,
  supplyAt: Date | string,
): TaxContext {
  if (context.taxRules) return context;
  if (operatorPaysTax(context) || context.mode !== 'regime') return context;
  const set = currentTaxRuleSet(context.regime);
  if (!set) return context;
  const at = supplyAt instanceof Date ? supplyAt : new Date(supplyAt);
  if (!Number.isFinite(at.getTime())) return context;
  return {
    ...context,
    taxRules: { set: set.id, version: set.version, supplyAt: at.toISOString() },
  };
}

/**
 * TAX-2: per-item exceptions to the business's tax-inclusive setting, by
 * menu item id (`settings.tax.itemPriceInclusion`): `true` = this item's
 * price includes the tax, `false` = it doesn't, absent = the business
 * setting.
 */
export type ItemPriceInclusion = Readonly<Record<string, boolean>>;

/**
 * Per-line tax info for new lines: the item's own rate (`customTaxRate`, else
 * the regime default) under a tax regime, or the business's flat rate.
 * TAX-2: under a regime, `taxInclusive` is written onto the line when the
 * business prices tax-inclusive or the item has its own setting
 * (`defaults.priceInclusion`), so the line keeps its meaning wherever it
 * goes (a merge into an order with another context). Absent otherwise:
 * a tax-exclusive business's lines are unchanged.
 */
export function lineTaxInfo(
  context: TaxContext,
  menuItem:
    | { id?: string; taxCode?: string; customTaxRate?: number }
    | undefined,
  defaults: {
    regimeDefaultRate: number;
    flatRate: number;
    priceInclusion?: ItemPriceInclusion | null;
  },
): { taxRate: number; taxCode?: string; taxInclusive?: boolean } {
  if (operatorPaysTax(context)) {
    return {
      taxRate: 0,
      ...(menuItem?.taxCode && { taxCode: menuItem.taxCode }),
    };
  }
  if (context.mode === 'regime') {
    const taxInclusive = linePriceInclusion(
      context,
      menuItem?.id,
      defaults.priceInclusion,
    );
    return {
      taxRate: menuItem?.customTaxRate ?? defaults.regimeDefaultRate,
      ...(menuItem?.taxCode && { taxCode: menuItem.taxCode }),
      ...(taxInclusive !== undefined && { taxInclusive }),
    };
  }
  return { taxRate: defaults.flatRate };
}

/**
 * TAX-2: whether a new line of `menuItemId` is priced tax-inclusive under
 * `context` (the order's own, stamped context): the item's exception, else
 * the context's setting. Undefined = nothing to write (a tax-exclusive
 * context and no exception, a flat rate, s.9(5)).
 */
export function linePriceInclusion(
  context: TaxContext | null | undefined,
  menuItemId: string | undefined,
  priceInclusion?: ItemPriceInclusion | null,
): boolean | undefined {
  if (!context || context.mode !== 'regime' || operatorPaysTax(context)) {
    return undefined;
  }
  const own =
    menuItemId !== undefined ? priceInclusion?.[menuItemId] : undefined;
  if (typeof own === 'boolean') return own;
  return context.pricesIncludeTax === true ? true : undefined;
}

/**
 * TAX-2: lines moving from one order into another (a merge) keep what their
 * price meant: a line without its own `taxInclusive` follows its order's
 * context, so when the two contexts disagree it is stamped with the source
 * order's setting before it joins the target. Unchanged otherwise.
 */
export function carryPriceInclusion<T extends { taxInclusive?: boolean }>(
  items: readonly T[],
  from: TaxContext | null | undefined,
  to: TaxContext | null | undefined,
): T[] {
  const src = from?.mode === 'regime' && from.pricesIncludeTax === true;
  const dst = to?.mode === 'regime' && to.pricesIncludeTax === true;
  if (src === dst) return [...items];
  return items.map((i) =>
    typeof i.taxInclusive === 'boolean' ? i : { ...i, taxInclusive: src },
  );
}

/**
 * RX-21: the schemes an order is priced under, from its stored pricing: the
 * rules it was rung up with, else (an order priced before `promotionRules`)
 * the ones that applied. Empty = none.
 */
export function pricingPromotionRules(
  pricing: Pick<PricedOrder, 'promotionRules' | 'promotions'> | null | undefined,
): PromotionRule[] {
  return pricing?.promotionRules ?? pricing?.promotions ?? [];
}

/**
 * RX-21: order lines with what `rules` take off each (`promotionId`,
 * `promotions`), worked out exactly as `priceOrder` will (live lines only;
 * cancelled lines lose the fields). Without rules the lines come back as
 * they are.
 */
export function itemsWithPromotions<
  T extends Parameters<typeof toPricingLines>[0][number] & PromotedLine & { status?: string },
>(items: readonly T[], rules: readonly PromotionRule[] | null | undefined): T[] {
  if (!rules?.length) return [...items];
  const live = items.filter((i) => i.status !== 'cancelled');
  const lines = toPricingLines(live);
  const r = resolvePromotions(
    lines.map((l) => ({
      id: l.id,
      amount: l.amount,
      ...(typeof l.quantity === 'number' && { quantity: l.quantity }),
      ...(l.menuItemId && { menuItemId: l.menuItemId }),
      ...(l.categoryId && { categoryId: l.categoryId }),
      ...(l.variantId && { variantId: l.variantId }),
    })),
    rules,
  );
  const byLine = Object.fromEntries(lines.flatMap((l, i) => (r.lines[i] ? [[l.id, r.lines[i]!]] : [])));
  return withLinePromotions(items, byLine);
}

/**
 * RX-22: the till's "add N more to get …" hints for order lines under
 * `rules` (`promotionHints`), on exactly the lines `itemsWithPromotions`
 * prices (live lines only). The server's quote and the offline till both
 * call this, so they show the same nudge. Empty without rules.
 */
export function orderPromotionHints<
  T extends Parameters<typeof toPricingLines>[0][number] & { status?: string },
>(items: readonly T[], rules: readonly PromotionRule[] | null | undefined): PromotionHint[] {
  if (!rules?.length) return [];
  const lines = toPricingLines(items.filter((i) => i.status !== 'cancelled'));
  return promotionHints(
    lines.map((l) => ({
      id: l.id,
      amount: l.amount,
      ...(typeof l.quantity === 'number' && { quantity: l.quantity }),
      ...(l.menuItemId && { menuItemId: l.menuItemId }),
      ...(l.categoryId && { categoryId: l.categoryId }),
      ...(l.variantId && { variantId: l.variantId }),
    })),
    rules,
  );
}

/** Order item JSON → pricing lines (cancelled lines must be filtered first). */
export function toPricingLines(
  items: Array<{
    id: string;
    name: string;
    totalPrice: number;
    taxRate?: number;
    taxCode?: string;
    quantity?: number;
    taxCategory?: string;
    taxInclusive?: boolean;
    /** RX-20: the line's discount (`{ type, value, amount }` as stored). */
    lineDiscount?: { type?: unknown; value?: unknown } | null;
    /** RX-21: what schemes match the line by. */
    menuItemId?: string;
    categoryId?: string;
    variantId?: string;
    /** RX-70: an estimate's hand-typed line: no scheme matches it. */
    noSchemes?: boolean;
  }>,
  fallbackRate = 0,
): PricingLine[] {
  return items.map((i) => ({
    id: i.id,
    name: i.name,
    amount: i.totalPrice,
    taxRate: i.taxRate ?? fallbackRate,
    ...(i.taxCode && { taxCode: i.taxCode }),
    ...(typeof i.quantity === 'number' && { quantity: i.quantity }),
    ...(i.taxCategory && { taxCategory: i.taxCategory }),
    ...(typeof i.taxInclusive === 'boolean' && {
      taxInclusive: i.taxInclusive,
    }),
    ...(normalizeLineDiscount(i.lineDiscount) && {
      lineDiscount: normalizeLineDiscount(i.lineDiscount)!,
    }),
    ...(typeof i.menuItemId === 'string' && i.menuItemId && { menuItemId: i.menuItemId }),
    ...(typeof i.categoryId === 'string' && i.categoryId && { categoryId: i.categoryId }),
    ...(typeof i.variantId === 'string' && i.variantId && { variantId: i.variantId }),
    ...(i.noSchemes === true && { noSchemes: true }),
  }));
}

/**
 * The business's own pricing settings, never the request body: the flat tax
 * rate (`settings.taxRate`, used when no tax regime is on) and the service
 * charge (`settings.serviceCharge`, percent of the discounted subtotal — a
 * number or `{ type: 'percentage', value }`). Both clamp to 0..100. POS,
 * online and QR all read them through here.
 */
export function businessPricingSettings(settings: unknown): {
  taxRate: number;
  serviceChargeRate?: number;
} {
  const s = (settings ?? {}) as Record<string, unknown>;
  const clampPct = (v: unknown): number | undefined => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return Math.min(100, n);
  };
  const sc = s.serviceCharge as
    number | string | { type?: string; value?: unknown } | undefined;
  const serviceChargeRate =
    sc && typeof sc === 'object'
      ? sc.type === 'percentage' || sc.type === undefined
        ? clampPct(sc.value)
        : undefined
      : clampPct(sc);
  return {
    taxRate: clampPct(s.taxRate) ?? 0,
    ...(serviceChargeRate !== undefined && { serviceChargeRate }),
  };
}
