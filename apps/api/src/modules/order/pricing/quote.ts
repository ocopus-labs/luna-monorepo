// CH-9: OrderService.quoteOrder as named steps, the reads in the order they
// always ran: the lines priced from the menu → the outlet → tax → schemes →
// the discount approval check → delivery → coupon / manual discount →
// the bill → points. Nothing is written.
import type { BusinessId } from '@ocopus/domain';
import {
  billDiscountForApproval,
  hasLineDiscounts,
  netSubtotal,
  priceOrder,
  toPricingLines,
  withTaxRules,
} from '@ocopus/domain';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { roundMoney } from 'src/lib/payments';
import type { OrderPricing } from '../interfaces';
import type {
  OrderPricingDeps,
  QuoteBill,
  QuoteCart,
  QuoteOrderInput,
  QuoteOrderResult,
} from '../interfaces/order-pricing.interface';
import { resolveAggregatorOrder } from '../order-aggregator';
import { assertDiscountAllowed } from './discount-rules';
import {
  annotateQuoteLines,
  extraPricingLines,
  quoteLinesOf,
  quotePricingLines,
  stampSchemes,
} from './quote-lines';
import { quoteHints, quoteResponse } from './quote-response';

async function readOutlet(businessId: BusinessId, deps: OrderPricingDeps) {
  // Tax settings and type ride on the same read (perf PR 2).
  return deps.prisma.business.findUnique({
    where: { id: businessId },
    select: {
      currency: true,
      settings: true,
      address: true,
      type: true,
      // RX-21: whether schemes are on, and the zone their windows are in.
      enabledFeatures: true,
      timezone: true,
    },
  });
}

/** The lines priced, taxed and with the schemes running now on them. */
async function quoteCart(
  input: QuoteOrderInput,
  deps: OrderPricingDeps,
): Promise<QuoteCart> {
  const { businessId, dto } = input;
  const { menu, lines: priced } = await deps.priceLines(businessId, dto.items);
  const outlet = await readOutlet(businessId, deps);
  // AG-02: an app order prices with no output GST (s.9(5)), no service
  // charge and no zone delivery fee (the app delivers).
  const app = resolveAggregatorOrder(dto, outlet?.settings, { forQuote: true });
  const rates = deps.appOrderRates(deps.pricingSettings(outlet?.settings), app);
  const tax = await deps.resolveTax(
    businessId,
    dto.customerId,
    rates.taxRate,
    menu.items,
    app?.taxRegime,
    null,
    outlet,
  );
  const lines = quotePricingLines(priced, tax);
  const quoteLines = quoteLinesOf(priced, lines);
  // Never on an app (Swiggy/Zomato) order: the app priced it.
  const schemes = app
    ? []
    : await deps.runningSchemes(businessId, outlet, new Date());
  stampSchemes(lines, schemes);
  // RX-70: an estimate's hand-typed lines, after the schemes (never matched).
  if (input.extraLines?.length) {
    lines.push(...extraPricingLines(input.extraLines, tax));
  }
  return { input, outlet, priced, lines, quoteLines, rates, tax, schemes, app };
}

/**
 * RX-20: line discounts in range; the cap and approval over the bill's
 * line + order discounts (the order discount alone without them).
 */
async function assertQuoteDiscount(
  cart: QuoteCart,
  deps: OrderPricingDeps,
): Promise<void> {
  const { dto, actor, businessId } = cart.input;
  deps.assertLineDiscounts(cart.priced, dto.items);
  const bill = billDiscountForApproval(cart.lines, dto.discount);
  if (!bill) return;
  if (dto.discount && hasLineDiscounts(cart.lines)) {
    assertDiscountAllowed(dto.discount, netSubtotal(cart.lines), {
      role: USER_ROLES.RESTAURANT_OWNER,
    });
  }
  const token = dto.managerApprovalToken;
  const needsApproval = assertDiscountAllowed(
    bill.discount,
    bill.subtotal,
    actor,
    !!token,
  );
  if (!needsApproval) return;
  await deps.checkManagerApproval({
    businessId,
    token: token,
    discount: bill.discount,
    subtotal: bill.subtotal,
    actor,
  });
}

function quoteDelivery(cart: QuoteCart, deps: OrderPricingDeps) {
  const { dto, actor, businessId } = cart.input;
  if (dto.orderType !== 'delivery' || cart.app) return null;
  return deps.deliveryChargeFor(
    businessId,
    dto,
    // CH-6b: the zone minimum on the net subtotal, as create.
    netSubtotal(cart.lines),
    cart.outlet?.address,
    actor?.role,
  );
}

/** The bill through the shared engine, as `createOrder` will price it. */
function priceQuote(
  cart: QuoteCart,
  bill: Pick<QuoteBill, 'promos' | 'delivery'>,
  pointsValue?: number,
): OrderPricing {
  const { promos, delivery } = bill;
  return priceOrder({
    lines: toPricingLines(cart.lines),
    ...(promos.discount && { discount: promos.discount }),
    ...(pointsValue && { pointsValue }),
    ...(cart.rates.serviceChargeRate != null && {
      serviceChargeRate: cart.rates.serviceChargeRate,
    }),
    // QA P0-4: dine-in only (one rule in `priceOrder`).
    orderType: cart.input.dto.orderType ?? 'dine_in',
    ...(delivery && { deliveryFee: delivery.fee }),
    // CX5 (plan §4.13): the fee is taxed at the principal supply's rate.
    ...(delivery && { deliveryFeeTaxed: true }),
    ...(cart.schemes.length > 0 && { promotions: cart.schemes }),
    // TAX-1: the rate rules in force now, as `createOrder` stamps them.
    tax: withTaxRules(cart.tax.context, new Date()),
  });
}

/** The points the till asked for, priced on (a preview: nothing spent). */
async function withPoints(
  cart: QuoteCart,
  bill: QuoteBill,
  discounted: number,
  deps: OrderPricingDeps,
): Promise<OrderPricing> {
  const { dto, businessId } = cart.input;
  if (!dto.loyaltyRedemption) return bill.pricing;
  const lr = await deps.previewRedemption(
    businessId,
    dto.customerId,
    dto.loyaltyRedemption.points,
    discounted,
  );
  const pricing = priceQuote(cart, bill, lr.value);
  pricing.loyaltyRedemption = { ...lr, value: pricing.pointsDiscount ?? 0 };
  return pricing;
}

async function quoteBill(
  cart: QuoteCart,
  deps: OrderPricingDeps,
): Promise<QuoteBill> {
  const { dto, businessId } = cart.input;
  const delivery = await quoteDelivery(cart, deps);
  // RX-20: net of line discounts (Σ lines without them, as before).
  const subtotal = netSubtotal(cart.lines);
  const promos = await deps.resolveTillPromotions(businessId, dto, subtotal);
  const first = priceQuote(cart, { promos, delivery });
  const discounted = roundMoney(first.subtotal - first.discountAmount);
  // What the till may offer in points on this bill (advisory, no writes).
  const loyalty = dto.customerId
    ? await deps.loyalty.quoteRedemption(businessId, dto.customerId, discounted)
    : null;
  const bill = { pricing: first, loyalty, delivery, promos };
  const pricing = await withPoints(cart, bill, discounted, deps);
  if (promos.coupon) pricing.coupon = promos.coupon.terms;
  return { ...bill, pricing };
}

/**
 * Price a cart exactly as createOrder would — server menu prices, the
 * business's tax and service charge, the shared pricing engine — without
 * writing anything. Every menu item id is checked against this business's
 * own menu (priceLines), so a quote can't read another tenant's items or
 * prices. `lines` echoes each line as the server priced it, in request
 * order, so the till can show per-line amounts without doing maths.
 */
export async function quoteOrder(
  input: QuoteOrderInput,
  deps: OrderPricingDeps,
): Promise<QuoteOrderResult> {
  const cart = await quoteCart(input, deps);
  await assertQuoteDiscount(cart, deps);
  const bill = await quoteBill(cart, deps);
  const hints = quoteHints(cart);
  annotateQuoteLines(cart.quoteLines, bill.pricing, cart.lines);
  return quoteResponse(cart, bill, hints);
}
