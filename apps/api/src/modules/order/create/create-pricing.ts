// CH-6: the bill. Coupon or manual discount (never both), then points, then
// service charge on the discounted subtotal, tax per line, delivery fee;
// the offline re-price flag and the instant sale's payment check.
import { ConflictException } from '@nestjs/common';
import {
  netSubtotal,
  priceOrder,
  sameMoney,
  toPricingLines,
  type PromotionRule,
  type TaxContext,
} from '@ocopus/domain';
import { roundMoney } from 'src/lib/payments';
import type { OrderLoyaltyRedemption } from 'src/modules/loyalty';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { OrderDeliveryCharge } from 'src/lib/orders/order-lifecycle';
import type { OrderPricing } from '../interfaces';
import type {
  CreateBasis,
  CreateOrderDeps,
  CreatePromos,
  CreateRates,
  CreateRequest,
} from '../interfaces/order-create.interface';

/** What the bill is priced from, besides the lines. */
export interface BillInputs {
  rates: CreateRates;
  taxContext: TaxContext;
  schemes: PromotionRule[];
  delivery: OrderDeliveryCharge | null;
}

/** CX5 (plan §4.13): the fee is taxed at the principal supply's rate. */
const deliveryFeeFields = (delivery: OrderDeliveryCharge | null) =>
  delivery && { deliveryFee: delivery.fee, deliveryFeeTaxed: true };

function priceBill(
  b: CreateBasis,
  inputs: BillInputs & { promos: CreatePromos },
  pointsValue?: number,
): OrderPricing {
  const { rates, promos, schemes } = inputs;
  return priceOrder({
    lines: toPricingLines(b.start.items),
    ...(promos.discount && { discount: promos.discount }),
    ...(pointsValue && { pointsValue }),
    ...(rates.serviceChargeRate != null && {
      serviceChargeRate: rates.serviceChargeRate,
    }),
    // QA P0-4: dine-in only (one rule in `priceOrder`).
    orderType: b.place.dto.orderType ?? 'dine_in',
    ...deliveryFeeFields(inputs.delivery),
    ...(schemes.length > 0 && { promotions: schemes }),
    tax: inputs.taxContext,
  });
}

/**
 * Points checked here against the balance now; spent (and re-checked under
 * the account lock) inside the order transaction.
 */
async function redeemPoints(
  b: CreateBasis,
  priced: { pricing: OrderPricing; discountedSubtotal: number },
  reprice: (pointsValue?: number) => OrderPricing,
  deps: CreateOrderDeps,
): Promise<{
  pricing: OrderPricing;
  redemption: OrderLoyaltyRedemption | null;
}> {
  const { dto } = b.place;
  if (!dto.loyaltyRedemption) {
    return { pricing: priced.pricing, redemption: null };
  }
  const preview = await deps.previewRedemption(
    b.req.businessId,
    dto.customerId,
    dto.loyaltyRedemption.points,
    priced.discountedSubtotal,
  );
  const pricing = reprice(preview.value);
  const redemption = { ...preview, value: pricing.pointsDiscount ?? 0 };
  pricing.loyaltyRedemption = redemption;
  return { pricing, redemption };
}

/**
 * RX-20: a coupon's minimum and value are on the net subtotal (after line
 * discounts); without line discounts it is Σ lines, as before.
 */
export async function priceCreateOrder(
  b: CreateBasis,
  inputs: BillInputs,
  deps: CreateOrderDeps,
) {
  const promos = await deps.resolveTillPromotions(
    b.req.businessId,
    b.place.dto,
    netSubtotal(b.start.items),
  );
  const reprice = (pointsValue?: number) =>
    priceBill(b, { ...inputs, promos }, pointsValue);
  const first = reprice();
  const discountedSubtotal = roundMoney(first.subtotal - first.discountAmount);
  const { pricing, redemption } = await redeemPoints(
    b,
    { pricing: first, discountedSubtotal },
    reprice,
    deps,
  );
  if (promos.coupon) pricing.coupon = promos.coupon.terms;
  return { promos, pricing, redemption, discountedSubtotal };
}

const repricedSinceCapture = (
  offline: OfflineContext | undefined,
  total: number,
): offline is OfflineContext =>
  offline?.fields.capturedTotal !== undefined &&
  !sameMoney(offline.fields.capturedTotal, total);

/**
 * Offline till promotions aren't in the price book: the server's result
 * under today's rules stands, and a total that differs from the one the
 * device showed goes to the manager (OFF-03a as-built, brief §4.1).
 */
export function flagOfflineReprice(
  offline: OfflineContext | undefined,
  pricing: OrderPricing,
): void {
  if (!repricedSinceCapture(offline, pricing.total)) return;
  offline.flags.add('repriced');
  offline.notes.capturedTotal = offline.fields.capturedTotal;
  offline.notes.serverTotal = pricing.total;
}

/**
 * A sale with something to pay carries a payment, offline too: a counter
 * order may never sit open and unpaid in a food business. Online the
 * payments cover the bill exactly.
 */
const tenderMismatch = (
  req: CreateRequest,
  tendered: number,
  total: number,
): boolean =>
  (req.settle.payments.length === 0 && total > 0.005) ||
  (!req.lenient && !sameMoney(tendered, total));

/**
 * ORD-3: the payments must cover the server's bill exactly (never the
 * client's figure). Offline the money was taken: a gap is settled by the
 * OFF-06 rules in the transaction (write-off of a re-price, excess cash
 * owed back), never refused.
 */
export async function assertInstantSalePaid(
  req: CreateRequest,
  pricing: OrderPricing,
  deps: CreateOrderDeps,
): Promise<void> {
  const settle = req.settle;
  if (!settle) return;
  const tendered = roundMoney(
    settle.payments.reduce((sum, t) => sum + t.amount, 0),
  );
  if (tenderMismatch(req, tendered, pricing.total)) {
    throw new ConflictException({
      code: 'INSTANT_SALE_TOTAL_MISMATCH',
      message: `The bill is ${pricing.total}; the payments add up to ${tendered}. Take the bill's total.`,
      details: { expected: pricing.total, tendered },
    });
  }
  await deps.payments().prepareInstantSale(
    req.businessId,
    settle,
    {
      ipAddress: req.context?.ipAddress,
      userAgent: req.context?.userAgent,
      actorRole: req.context?.actorRole,
    },
    req.offline,
  );
}
