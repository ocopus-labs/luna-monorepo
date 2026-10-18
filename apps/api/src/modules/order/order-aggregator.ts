import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  aggregatorChannelLabel,
  aggregatorChannelSettings,
  aggregatorSettingsOf,
  isAggregatorChannel,
  normalizeExternalOrderId,
  orderTaxRegimeFor,
  type AggregatorChannel,
  type OrderTaxRegime,
} from '@ocopus/domain';

/**
 * Swiggy & Zomato orders keyed in at the till (restroiq-gaps-brief §3, phase
 * A, AG-02). The rules a staff request has to meet, and what the server
 * derives from it; every money consequence (no GST under s.9(5), paid to the
 * app at creation, no drawer, no tax invoice number) follows from the
 * `AggregatorOrder` this returns, never from anything else the client sends.
 */

export interface AggregatorOrder {
  orderSource: 'aggregator';
  channel: AggregatorChannel;
  /** Normalised; null only on a quote (the id isn't needed to price). */
  externalOrderId: string | null;
  taxRegime: OrderTaxRegime;
}

/** The fields of a quote or create body this reads. */
export interface AggregatorRequestFields {
  orderSource?: string;
  channel?: string;
  externalOrderId?: string;
  orderType?: string;
  tableId?: string;
  customerId?: string;
  couponCode?: string;
  loyaltyRedemption?: unknown;
}

/** App orders are delivered or picked up by the app's rider. */
const APP_ORDER_TYPES = ['delivery', 'takeaway'];

function invalid(reason: string, message: string): BadRequestException {
  return new BadRequestException({
    code: 'AGGREGATOR_ORDER_INVALID',
    message,
    details: { reason },
  });
}

/**
 * Null for a till order. For `orderSource: 'aggregator'`: the channel (on in
 * Settings › Online apps), the normalised app order id (required unless
 * `forQuote`), and the server's tax treatment. A body that names a channel
 * or app id without the source, or puts a table, a customer, a coupon or
 * points on an app order, is refused: none of those can belong to an order
 * the app sold to its own customer.
 */
export function resolveAggregatorOrder(
  dto: AggregatorRequestFields,
  businessSettings: unknown,
  opts: { forQuote?: boolean } = {},
): AggregatorOrder | null {
  const shape = validateAggregatorRequest(dto, opts);
  if (!shape) return null;
  const { channel, externalOrderId } = shape;
  const config = aggregatorChannelSettings(
    aggregatorSettingsOf(businessSettings),
    channel,
  );
  if (!config.enabled) {
    throw new BadRequestException({
      code: 'AGGREGATOR_CHANNEL_DISABLED',
      message: `${aggregatorChannelLabel(channel)} is switched off in Settings › Online apps.`,
      details: { channel, app: aggregatorChannelLabel(channel) },
    });
  }
  return {
    orderSource: 'aggregator',
    channel,
    externalOrderId,
    taxRegime: orderTaxRegimeFor('aggregator', channel),
  };
}

/**
 * The request-only half of {@link resolveAggregatorOrder}, with no reads:
 * the create path runs it first, before any id in the body is looked up.
 */
export function validateAggregatorRequest(
  dto: AggregatorRequestFields,
  opts: { forQuote?: boolean } = {},
): { channel: AggregatorChannel; externalOrderId: string | null } | null {
  if (dto.orderSource !== 'aggregator') {
    if (dto.channel || dto.externalOrderId) {
      throw invalid(
        'not_an_app_order',
        'An app and app order id only go on an online-app order.',
      );
    }
    return null;
  }
  if (!isAggregatorChannel(dto.channel)) {
    throw invalid('channel_required', 'Choose which app the order came from.');
  }
  const externalOrderId = normalizeExternalOrderId(dto.externalOrderId);
  if (!externalOrderId && (!opts.forQuote || dto.externalOrderId)) {
    throw invalid(
      'external_order_id_invalid',
      'Enter the order id the app shows (letters, digits, - _ /; up to 40).',
    );
  }
  if (dto.orderType && !APP_ORDER_TYPES.includes(dto.orderType)) {
    throw invalid(
      'order_type',
      'An app order is a delivery or a pickup, not dine-in.',
    );
  }
  if (dto.tableId) {
    throw invalid('table', 'An app order has no table.');
  }
  if (dto.customerId) {
    throw invalid(
      'customer',
      "An app order belongs to the app's customer; don't attach one of yours.",
    );
  }
  if (dto.couponCode) {
    throw invalid('coupon', 'Coupons are not used on app orders.');
  }
  if (dto.loyaltyRedemption) {
    throw invalid('points', 'Loyalty points are not used on app orders.');
  }
  return { channel: dto.channel, externalOrderId };
}

/** The 409 for an app order id already on the books. */
export function aggregatorDuplicate(
  channel: AggregatorChannel,
  externalOrderId: string,
  existing?: { id: string; orderNumber: string } | null,
): ConflictException {
  return new ConflictException({
    code: 'AGGREGATOR_ORDER_DUPLICATE',
    message: `${aggregatorChannelLabel(channel)} order #${externalOrderId} is already on the books.`,
    details: {
      channel,
      externalOrderId,
      ...(existing && {
        orderId: existing.id,
        orderNumber: existing.orderNumber,
      }),
    },
  });
}

/**
 * App orders are paid to the app as they are placed, at the app's price for
 * what it sold. Their lines, discount and table are fixed from then on:
 * cancelling a line (the app refunds its customer) or the order is the only
 * change, and it goes through the refund path back to the app.
 */
export function assertAppOrderEditable(order: {
  orderSource?: string | null;
}): void {
  if (order.orderSource === 'aggregator') {
    throw new ConflictException({
      code: 'AGGREGATOR_ORDER_LOCKED',
      message:
        "App orders can't be changed after they're placed. Cancel a line or the order instead.",
    });
  }
}
