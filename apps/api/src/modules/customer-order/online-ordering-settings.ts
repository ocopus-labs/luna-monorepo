import { BadRequestException, ConflictException } from '@nestjs/common';
import type { DeliverySettings } from '@ocopus/domain';
import { defaultOnlinePaymentMethods } from '@ocopus/domain';
import { normaliseBusinessHoursInput } from 'src/lib/common/utils/business-hours.util';
import type { UpdateOnlineOrderingSettingsDto } from './dto';
import type { OnlineOrderingConfig } from './interfaces';
import { DEFAULT_ONLINE_ORDERING_CONFIG } from './interfaces';

/** A storefront settings save without its optimistic-lock version. */
export type OnlineOrderingSettingsPatch = Omit<
  UpdateOnlineOrderingSettingsDto,
  'expectedVersion'
>;

/** A gateway readiness answer (`PaymentCredentialsService.getReadiness`). */
export type GatewayReadiness = { ready: boolean; status: string };

type Fields = Record<string, unknown>;

const invalid = (message: string, details: Fields) =>
  new BadRequestException({
    code: 'ONLINE_ORDERING_INVALID',
    message,
    details,
  });

/** `codFor` merges switch by switch; an undefined switch keeps the stored one. */
function mergeCodFor(stored: unknown, patch: object): Fields {
  return {
    ...((stored as Fields) ?? {}),
    ...Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined),
    ),
  };
}

/**
 * Delivery hours, checked like business hours (BE-SET-06) and stored
 * normalised; `null` clears them (= the business hours).
 */
function deliveryWindowsFrom(value: unknown): Fields | null {
  if (value === null) return null;
  const checked = normaliseBusinessHoursInput(value);
  if (checked.ok === false) {
    const bad = checked as { day: string | null; reason: string };
    throw invalid(
      'Check the delivery hours: each day needs an opening and a closing time.',
      { reason: 'delivery_hours', day: bad.day, problem: bad.reason },
    );
  }
  return (checked as { hours: Fields }).hours;
}

const isCodForPatch = (key: string, value: unknown): value is object =>
  key === 'codFor' && !!value && typeof value === 'object';

/** One key of a delivery-settings patch, merged over what is stored. */
function mergedDeliveryValue(
  base: Fields,
  key: string,
  value: unknown,
): unknown {
  if (isCodForPatch(key, value)) return mergeCodFor(base.codFor, value);
  if (key === 'windows') return deliveryWindowsFrom(value);
  return value;
}

/**
 * CX5: a partial delivery-settings save over what is stored. Delivery hours
 * are checked like business hours (BE-SET-06) and stored normalised; `null`
 * clears them (= the business hours).
 */
export function mergeDeliverySettings(
  stored: unknown,
  patch: object,
): Partial<DeliverySettings> {
  const base: Fields =
    stored && typeof stored === 'object' ? { ...(stored as Fields) } : {};
  const next: Fields = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    next[key] = mergedDeliveryValue(base, key, value);
  }
  return next as Partial<DeliverySettings>;
}

/** Phone verification at checkout isn't offered yet: a save turning it on is refused. */
export function assertPhoneVerificationOff(
  dto: OnlineOrderingSettingsPatch,
): void {
  if (dto.requirePhoneVerification !== true) return;
  throw invalid(
    'Phone verification is not available yet. Customers sign in with Google or check out as guests.',
    { reason: 'phone_verification_unavailable' },
  );
}

/**
 * `online` is offered only with a gateway that settles (SET-FR-41,
 * BE-SET-04). Checked when the store is switched on or its methods change; a
 * stored `online` whose gateway broke later doesn't block unrelated saves
 * (the settings page warns about it instead).
 */
export function saveNeedsGatewayReadiness(
  dto: OnlineOrderingSettingsPatch,
): boolean {
  return dto.enabled === true || dto.acceptedPaymentMethods !== undefined;
}

/**
 * The config a save produces: defaults, then what is stored, then the patch.
 * CQ-15: payment methods nobody saved default to cash, plus `online` only
 * when `paymentsReady`, so `{ enabled: true }` alone never trips
 * `PAYMENT_GATEWAY_NOT_READY`; stored or sent methods are kept as they are.
 */
export function nextOnlineOrderingConfig(
  storedOnline: Partial<OnlineOrderingConfig>,
  dto: OnlineOrderingSettingsPatch,
  paymentsReady = false,
): OnlineOrderingConfig {
  return {
    ...DEFAULT_ONLINE_ORDERING_CONFIG,
    acceptedPaymentMethods: defaultOnlinePaymentMethods(paymentsReady),
    ...storedOnline,
    ...dto,
    // CX5: delivery rules merge key by key over what is stored.
    ...(dto.delivery && {
      delivery: mergeDeliverySettings(storedOnline.delivery, dto.delivery),
    }),
  };
}

const opensWithoutOrderType = (config: OnlineOrderingConfig) =>
  config.enabled && !config.acceptsTakeaway && !config.acceptsDelivery;

const opensWithoutPaymentMethod = (config: OnlineOrderingConfig) =>
  config.enabled && config.acceptedPaymentMethods.length === 0;

const offersOnlineWithoutGateway = (
  config: OnlineOrderingConfig,
  readiness: GatewayReadiness | null,
) =>
  !!readiness &&
  !readiness.ready &&
  config.enabled &&
  config.acceptedPaymentMethods.includes('online');

function gatewayNotReadyMessage(status: string): string {
  return status === 'webhook_secret_missing'
    ? 'Pay online needs the gateway webhook secret: payments would never be confirmed. Add it in Payment credentials, or remove Pay online.'
    : 'Pay online needs a connected payment gateway. Connect Razorpay or Stripe in Payment credentials, or remove Pay online.';
}

/**
 * The rules a saved storefront config must meet (BE-SET-06): an enabled store
 * takes at least one order type and one payment method, and `online` needs a
 * ready gateway when `readiness` was evaluated for this save.
 */
export function assertOnlineOrderingConfig(
  config: OnlineOrderingConfig,
  readiness: GatewayReadiness | null,
): void {
  if (opensWithoutOrderType(config)) {
    throw invalid(
      'Choose at least one order type (takeaway) to open the store.',
      { reason: 'no_order_type' },
    );
  }
  if (opensWithoutPaymentMethod(config)) {
    throw invalid('Choose at least one payment method to open the store.', {
      reason: 'no_payment_method',
    });
  }
  if (offersOnlineWithoutGateway(config, readiness)) {
    throw new ConflictException({
      code: 'PAYMENT_GATEWAY_NOT_READY',
      message: gatewayNotReadyMessage(readiness.status),
      details: { status: readiness.status },
    });
  }
}
