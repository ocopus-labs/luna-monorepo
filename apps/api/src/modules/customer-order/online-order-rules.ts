import { BadRequestException } from '@nestjs/common';
import type { StoreOpenState } from 'src/lib/common/utils/store-hours.util';
import {
  DEFAULT_ONLINE_ORDERING_CONFIG,
  DEFAULT_ORDERING_SETTINGS,
  type OnlineOrderingConfig,
  type OrderingSettings,
} from './interfaces';

/** `settings.ordering.onlineOrdering` over its defaults (never throws). */
export function onlineOrderingConfigOf(
  settings: unknown,
): OnlineOrderingConfig {
  const s = (settings ?? {}) as Record<string, unknown>;
  const ordering = {
    ...DEFAULT_ORDERING_SETTINGS,
    ...(s.ordering as Partial<OrderingSettings> | undefined),
  };
  return {
    ...DEFAULT_ONLINE_ORDERING_CONFIG,
    ...(ordering.onlineOrdering || {}),
  };
}

/**
 * Coded reasons the storefront can't take an order. The checkout throws them
 * as 400s; the public quote returns them as `blockers` so the page can say why
 * before the customer fills in a form (PRD 06 ONL-FR-09, -10, -14, -29).
 * Clients switch on `code`, never on `message`.
 */
export interface OrderBlocker {
  code:
    | 'STORE_CLOSED'
    | 'ORDER_TYPE_NOT_ACCEPTED'
    | 'BELOW_MINIMUM_ORDER'
    | 'DELIVERY_LOCATION_REQUIRED'
    | 'DELIVERY_OUT_OF_ZONE'
    | 'DELIVERY_BELOW_MINIMUM';
  message: string;
  details?: Record<string, unknown>;
}

export function onlineOrderingDisabled(): BadRequestException {
  return new BadRequestException({
    code: 'ONLINE_ORDERING_DISABLED',
    message: 'Online ordering is not enabled for this business',
  });
}

export function selfOrderDisabled(): BadRequestException {
  return new BadRequestException({
    code: 'SELF_ORDER_DISABLED',
    message: 'Self-ordering is not enabled for this business',
  });
}

export function storeClosedBlocker(store: StoreOpenState): OrderBlocker {
  return {
    code: 'STORE_CLOSED',
    message: store.nextOpenAt
      ? 'The restaurant is closed right now. You can order once it opens.'
      : 'The restaurant is closed right now.',
    details: { nextOpenAt: store.nextOpenAt, timezone: store.timezone },
  };
}

export function storeClosed(store: StoreOpenState): BadRequestException {
  return new BadRequestException(storeClosedBlocker(store));
}

export function orderTypeBlocker(
  config: { acceptsDelivery: boolean; acceptsTakeaway: boolean },
  orderType: 'takeaway' | 'delivery',
): OrderBlocker | null {
  if (orderType === 'delivery' && !config.acceptsDelivery) {
    return {
      code: 'ORDER_TYPE_NOT_ACCEPTED',
      message: 'Delivery orders are not accepted by this business',
      details: { orderType },
    };
  }
  if (orderType === 'takeaway' && !config.acceptsTakeaway) {
    return {
      code: 'ORDER_TYPE_NOT_ACCEPTED',
      message: 'Takeaway orders are not accepted by this business',
      details: { orderType },
    };
  }
  return null;
}

export function belowMinimumBlocker(
  minOrderAmount: number,
  subtotal: number,
): OrderBlocker | null {
  if (!(minOrderAmount > 0) || subtotal >= minOrderAmount) return null;
  return {
    code: 'BELOW_MINIMUM_ORDER',
    message: `Minimum order amount is ${minOrderAmount}. Your order total is ${subtotal}.`,
    details: {
      minOrderAmount,
      shortBy: Math.round((minOrderAmount - subtotal) * 100) / 100,
    },
  };
}

/** The human message of a Nest HTTP exception, whatever its body shape. */
export function exceptionMessage(error: {
  getResponse(): string | object;
  message: string;
}): string {
  const body = error.getResponse();
  if (typeof body === 'string') return body;
  const message = (body as { message?: unknown }).message;
  if (Array.isArray(message)) return message.map(String).join(', ');
  if (typeof message === 'string') return message;
  return error.message;
}

/** A coded 400 from `resolveDeliveryCharge`, as a blocker; else null. */
export function deliveryBlockerFrom(error: unknown): OrderBlocker | null {
  if (!(error instanceof BadRequestException)) return null;
  const body = error.getResponse() as {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
  if (
    body?.code === 'DELIVERY_LOCATION_REQUIRED' ||
    body?.code === 'DELIVERY_OUT_OF_ZONE' ||
    body?.code === 'DELIVERY_BELOW_MINIMUM'
  ) {
    return {
      code: body.code,
      message: String(body.message ?? ''),
      ...(body.details && { details: body.details }),
    };
  }
  return null;
}
