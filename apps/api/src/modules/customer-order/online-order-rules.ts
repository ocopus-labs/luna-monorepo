import { BadRequestException } from '@nestjs/common';
import {
  COD_REFUSAL_CODES,
  COD_REFUSAL_MESSAGES,
  codRefusal,
  deliverySettingsOf,
  type CodCheckInput,
  type DeliverySettings,
} from '@ocopus/domain';
import {
  storeOpenState,
  type StoreOpenState,
} from 'src/lib/common/utils/store-hours.util';
import type { BusinessHours } from 'src/lib/common/utils/business-hours.util';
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
 * Whether the owner has saved their own storefront payment methods. Unsaved,
 * the methods are resolved from payments readiness (CQ-15).
 */
export function hasSavedPaymentMethods(settings: unknown): boolean {
  const ordering = (settings as { ordering?: unknown } | null)?.ordering as
    | { onlineOrdering?: { acceptedPaymentMethods?: unknown } }
    | undefined;
  return Array.isArray(ordering?.onlineOrdering?.acceptedPaymentMethods);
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
    | 'DELIVERY_BELOW_MINIMUM'
    | 'DELIVERY_CLOSED';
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

/**
 * A coded 400 from the delivery charge (`GuestDelivery.resolveCharge`), as a
 * blocker; else null. `ORDER_TYPE_NOT_ACCEPTED` is the refusal when the API
 * runs without the delivery pack (BND-3b).
 */
export function deliveryBlockerFrom(error: unknown): OrderBlocker | null {
  if (!(error instanceof BadRequestException)) return null;
  const body = error.getResponse() as {
    code?: OrderBlocker['code'];
    message?: string;
    details?: Record<string, unknown>;
  };
  if (
    body?.code === 'ORDER_TYPE_NOT_ACCEPTED' ||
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

/** The owner's delivery rules (CX5), over their defaults. */
export function deliverySettingsFrom(
  config: OnlineOrderingConfig,
): DeliverySettings {
  return deliverySettingsOf(config.delivery);
}

/**
 * Outside the owner's delivery hours (plan §6.3), when they set any; the
 * store's own hours are checked separately (STORE_CLOSED). Read in the
 * outlet's timezone.
 */
export function deliveryClosedBlocker(
  settings: DeliverySettings,
  timezone: string | null | undefined,
  now: Date = new Date(),
): OrderBlocker | null {
  if (!settings.windows) return null;
  const state = storeOpenState(
    settings.windows as unknown as BusinessHours,
    timezone,
    now,
  );
  if (state.isOpen) return null;
  return {
    code: 'DELIVERY_CLOSED',
    message: state.nextOpenAt
      ? 'Delivery isn’t available right now. You can order for delivery once it opens, or pick up.'
      : 'Delivery isn’t available right now.',
    details: { nextOpenAt: state.nextOpenAt, timezone: state.timezone },
  };
}

/** The 400 codes, spelled out (the error-code registry spec reads them). */
const COD_ERROR_BODIES = {
  cod_off: { code: 'COD_NOT_AVAILABLE' },
  above_cap: { code: 'COD_ABOVE_CAP' },
  needs_verified_phone: { code: 'COD_NEEDS_VERIFIED_PHONE' },
  first_order_prepaid: { code: 'COD_FIRST_ORDER_PREPAID' },
} as const satisfies Record<keyof typeof COD_REFUSAL_CODES, { code: string }>;

/**
 * Methods paid at the door or counter, unpaid when the order is placed:
 * cash, UPI and a card on delivery / pickup. The COD rules cover all of them.
 */
export const PAY_AT_DOOR_METHODS: readonly string[] = ['cash', 'upi', 'card'];

/**
 * The COD refusal for an order as a coded 400 (plan §4.12), or null. Only
 * for "pay on delivery / pickup" ({@link PAY_AT_DOOR_METHODS}); the
 * business's own gateway is never refused here.
 */
export function codRefusalError(
  settings: DeliverySettings,
  paymentMethod: string,
  input: CodCheckInput,
): BadRequestException | null {
  if (!PAY_AT_DOOR_METHODS.includes(paymentMethod)) return null;
  const refusal = codRefusal(settings, input);
  if (!refusal) return null;
  return new BadRequestException({
    code: COD_ERROR_BODIES[refusal].code,
    message: COD_REFUSAL_MESSAGES[refusal],
    ...(refusal === 'above_cap' && { details: { codCap: settings.codCap } }),
  });
}
