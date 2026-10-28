// CH-9: what OrderService.quoteOrder answers, assembled as it always was.
import { orderPromotionHints, section95ShortLine } from '@ocopus/domain';
import type { OrderDeliveryCharge } from 'src/lib/orders/order-lifecycle';
import type {
  QuoteBill,
  QuoteCart,
  QuoteDeliveryBand,
  QuoteDeliveryZone,
  QuoteOrderResult,
} from '../interfaces/order-pricing.interface';

function deliveryZone(d: OrderDeliveryCharge): QuoteDeliveryZone | null {
  if (!d.zoneId) return null;
  return {
    zoneId: d.zoneId,
    zoneName: d.zoneName,
    estimatedMinutes: d.estimatedMinutes,
    minOrderAmount: d.minOrderAmount,
  };
}

/** CX5: the distance band that matched (no zone), else null. */
function deliveryBand(d: OrderDeliveryCharge): QuoteDeliveryBand | null {
  if (!d.bandId) return null;
  return {
    bandId: d.bandId,
    maxKm: d.bandMaxKm,
    distanceKm: d.distanceKm,
    estimatedMinutes: d.estimatedMinutes,
    minOrderAmount: d.minOrderAmount,
  };
}

function deliveryBlock(delivery: OrderDeliveryCharge | null) {
  if (!delivery) return {};
  return {
    deliveryZone: deliveryZone(delivery),
    deliveryBand: deliveryBand(delivery),
    // BE-DLV-07: the manager's fee and the matched fee it replaces.
    ...(delivery.override && {
      deliveryFeeOverride: {
        amount: delivery.override.amount,
        matchedFee: delivery.override.matchedFee,
      },
    }),
  };
}

function taxNoteOf(app: QuoteCart['app']): string | null {
  return app?.taxRegime === 'ecom_9_5' ? section95ShortLine(app.channel) : null;
}

/** RX-22: what the cart is one step short of, on the same lines and schemes. */
export function quoteHints(cart: QuoteCart) {
  return cart.schemes.length > 0
    ? orderPromotionHints(cart.lines, cart.schemes)
    : [];
}

export function quoteResponse(
  cart: QuoteCart,
  bill: QuoteBill,
  hints: ReturnType<typeof quoteHints>,
): QuoteOrderResult {
  const { app, outlet } = cart;
  return {
    pricing: bill.pricing,
    currency: outlet?.currency ?? 'INR',
    lines: cart.quoteLines,
    taxRegime: app?.taxRegime ?? 'regular',
    taxNote: taxNoteOf(app),
    // The offline till runs the same domain rule.
    ...(hints.length > 0 && { promotionHints: hints }),
    ...(bill.loyalty && { loyalty: bill.loyalty }),
    ...deliveryBlock(bill.delivery),
  };
}
