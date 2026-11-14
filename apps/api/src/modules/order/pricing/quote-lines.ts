// CH-9: the lines of OrderService.quoteOrder: as the shared engine prices
// them (TAX-2 MRP ceiling, RX-20 line discounts, RX-21 schemes) and as the
// till shows them (`QuoteLine`), unchanged.
import {
  assertLineWithinMrp,
  itemsWithPromotions,
  lineDiscountAmount,
  linePromotedAmount,
  pricedLineMrp,
  type PromotionRule,
} from '@ocopus/domain';
import type { OrderPricing } from '../interfaces';
import type { QuoteLine } from '../interfaces/order-service.interface';
import type {
  QuoteExtraLine,
  QuotePricingLine,
  QuoteTax,
} from '../interfaces/order-pricing.interface';
import type { PricedLine } from '../order-line-pricing';
import { asHttpOrderItemErrors } from '../order-modifier-validation';

type LineTaxInfo = ReturnType<QuoteTax['rateFor']>;

/** TAX-2: a line sold at the tag never above its MRP. */
function assertWithinMrp(line: PricedLine, i: number, info: LineTaxInfo) {
  asHttpOrderItemErrors(() =>
    assertLineWithinMrp(
      {
        menuItemId: line.menuItem.id,
        name: line.name,
        unitPrice: line.basePrice + line.modifierUnitPrice,
        lineIndex: i,
      },
      pricedLineMrp(line),
      info.taxInclusive,
    ),
  );
}

function pricingLine(
  line: PricedLine,
  i: number,
  info: LineTaxInfo,
): QuotePricingLine {
  return {
    id: `line-${i}`,
    name: line.name,
    // RX-21: what a scheme matches the line by.
    menuItemId: line.menuItem.id,
    ...(line.menuItem.categoryId && {
      categoryId: line.menuItem.categoryId,
    }),
    ...(line.variant && { variantId: line.variant.id }),
    quantity: line.quantity,
    totalPrice: line.totalPrice,
    // RX-20: priced off before the order discount and the tax.
    ...(line.lineDiscount && { lineDiscount: line.lineDiscount }),
    taxRate: info.taxRate,
    ...(info.taxCode && { taxCode: info.taxCode }),
    ...(info.taxInclusive !== undefined && {
      taxInclusive: info.taxInclusive,
    }),
  };
}

/** The lines as the shared engine prices them, each within its MRP. */
export function quotePricingLines(
  priced: PricedLine[],
  tax: QuoteTax,
): QuotePricingLine[] {
  return priced.map((line, i) => {
    const info = tax.rateFor(line.menuItem.id);
    assertWithinMrp(line, i, info);
    return pricingLine(line, i, info);
  });
}

/**
 * RX-70: an estimate's hand-typed lines, rated like a catalog line with no
 * item of its own: under a tax regime at the line's own rate (and HSN), with
 * the business's tax-inclusive setting; under a flat rate (or s.9(5)) the
 * rate every other line gets. No `menuItemId`, so no scheme matches them.
 */
export function extraPricingLines(
  extra: readonly QuoteExtraLine[],
  tax: QuoteTax,
): QuotePricingLine[] {
  // An id no menu item has: the regime default, the context's inclusion.
  const base = tax.rateFor('');
  const regime =
    tax.context.mode === 'regime' && tax.context.orderTaxRegime !== 'ecom_9_5';
  return extra.map((l) => ({
    id: l.id,
    name: l.name,
    menuItemId: '',
    // Not on the catalog: no scheme matches it or counts it (bill tiers).
    noSchemes: true,
    quantity: l.quantity,
    totalPrice: l.totalPrice,
    ...(l.lineDiscount && { lineDiscount: l.lineDiscount }),
    taxRate: regime ? l.taxRate : base.taxRate,
    ...(regime && l.taxCode && { taxCode: l.taxCode }),
    ...(base.taxInclusive !== undefined && {
      taxInclusive: base.taxInclusive,
    }),
  }));
}

/** Each line as the server priced it, in request order, for the till. */
export function quoteLinesOf(
  priced: PricedLine[],
  lines: QuotePricingLine[],
): QuoteLine[] {
  return priced.map((line, i) => ({
    lineIndex: i,
    menuItemId: line.menuItem.id,
    ...(line.variant && { variantId: line.variant.id }),
    name: line.name,
    quantity: line.quantity,
    basePrice: line.basePrice,
    modifierUnitPrice: line.modifierUnitPrice,
    totalPrice: line.totalPrice,
    taxRate: lines[i].taxRate,
    ...(line.lineDiscount?.amount && {
      lineDiscountAmount: line.lineDiscount.amount,
    }),
  }));
}

function withSchemeLineDiscount(l: QuotePricingLine): QuotePricingLine {
  if (!l.lineDiscount) return l;
  return {
    ...l,
    lineDiscount: {
      ...l.lineDiscount,
      amount: lineDiscountAmount(linePromotedAmount(l), l.lineDiscount),
    },
  };
}

/**
 * RX-21: the schemes running now, on the lines before anything else (price
 * rules, never part of what the STAFF cap judges); in place.
 */
export function stampSchemes(
  lines: QuotePricingLine[],
  schemes: PromotionRule[],
): void {
  if (schemes.length === 0) return;
  const stamped = itemsWithPromotions(lines, schemes).map((l) =>
    withSchemeLineDiscount(l),
  );
  lines.splice(0, lines.length, ...stamped);
}

/** RX-21: the scheme on the line, for the till. */
function stampLinePromotion(
  q: QuoteLine,
  pricing: OrderPricing,
  lines: QuotePricingLine[],
): void {
  const promo = pricing.promotionLines?.[`line-${q.lineIndex}`];
  if (!promo) return;
  q.promotionId = promo.promotionId;
  q.promotionName =
    promo.shares.find((s) => s.id === promo.promotionId)?.name ?? '';
  q.promotionAmount = promo.amount;
  // The line discount is on what the schemes left.
  const ld = lines[q.lineIndex]?.lineDiscount;
  if (ld?.amount) q.lineDiscountAmount = ld.amount;
}

/**
 * TAX-1: a line a rate rule re-rated (the apparel slab) shows the rate it
 * is charged at, not the item's configured one; RX-21: and its scheme.
 */
export function annotateQuoteLines(
  quoteLines: QuoteLine[],
  pricing: OrderPricing,
  lines: QuotePricingLine[],
): void {
  const charged = new Map(
    (pricing.taxBreakdown?.items ?? []).map((i) => [i.itemId, i]),
  );
  for (const q of quoteLines) {
    const tax = charged.get(`line-${q.lineIndex}`);
    q.taxRate = tax?.taxRate ?? q.taxRate;
    // CQ-6A: which rule set it, so the till can explain the slab.
    if (tax?.taxRule) q.taxRule = tax.taxRule;
    stampLinePromotion(q, pricing, lines);
  }
}
