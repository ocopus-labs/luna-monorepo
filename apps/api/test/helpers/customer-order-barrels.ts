/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Barrel stand-ins for the customer-order service specs (BND-3b).
 *
 * `CustomerOrderService` / `OnlineOrderService` import other modules through
 * their barrels (BND-2). A barrel also loads that module's `*.module.ts` and
 * controllers, which these specs never wanted (they mock `src/lib/common`
 * and the services they need). Each function here is a `jest.mock` factory
 * for one barrel exposing only the names those services use, each resolved
 * lazily from its own file, so a spec's existing `jest.mock` of that file
 * (`src/modules/order/order.gateway`, …) still applies exactly as before:
 *
 *   jest.mock('src/modules/order', () =>
 *     require('../../../test/helpers/customer-order-barrels').orderBarrel(),
 *   );
 */
type Lazy = Record<string, () => unknown>;

function lazy(entries: Lazy): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, get] of Object.entries(entries)) {
    Object.defineProperty(out, name, { get, enumerable: true });
  }
  return out;
}

const from =
  (path: string, name: string): (() => unknown) =>
  () =>
    (require(path) as Record<string, unknown>)[name];

export function orderBarrel(): Record<string, unknown> {
  return lazy({
    OrderGateway: from('src/modules/order/order.gateway', 'OrderGateway'),
    OrderService: from('src/modules/order/order.service', 'OrderService'),
    buildOrderReceipt: from(
      'src/modules/order/order-receipt',
      'buildOrderReceipt',
    ),
    // customer-cart-pricing (TAX-2) reads these from the barrel too.
    asHttpOrderItemErrors: from(
      'src/modules/order/order-modifier-validation',
      'asHttpOrderItemErrors',
    ),
    orderItemInvalid: from(
      'src/modules/order/order-modifier-validation',
      'orderItemInvalid',
    ),
    resolveLineModifiers: from(
      'src/modules/order/order-modifier-validation',
      'resolveLineModifiers',
    ),
    assertComboSellable: from(
      'src/modules/order/order-line-pricing',
      'assertComboSellable',
    ),
  });
}

export function taxBarrel(): Record<string, unknown> {
  return lazy({
    TaxService: from('src/modules/tax/tax.service', 'TaxService'),
    priceOrder: from('src/modules/tax/utils/order-pricing', 'priceOrder'),
    toPricingLines: from(
      'src/modules/tax/utils/order-pricing',
      'toPricingLines',
    ),
    validateRegistrationNumber: from(
      'src/modules/tax/utils/tax-validators',
      'validateRegistrationNumber',
    ),
  });
}

export function subscriptionBarrel(): Record<string, unknown> {
  return lazy({
    DodoService: from(
      'src/modules/subscription/dodo/dodo.service',
      'DodoService',
    ),
    UsageTrackingService: from(
      'src/modules/subscription/usage-tracking.service',
      'UsageTrackingService',
    ),
  });
}

export function inventoryBarrel(): Record<string, unknown> {
  return lazy({
    StockAvailabilityService: from(
      'src/modules/inventory/stock-availability.service',
      'StockAvailabilityService',
    ),
  });
}

class RazorpayService {}
class RazorpaySettlementService {}
class OnlineStripeIntentDto {}

export function paymentBarrel(): Record<string, unknown> {
  return lazy({
    UpiService: from('src/modules/payment/upi/upi.service', 'UpiService'),
    StripeGateway: from(
      'src/modules/payment/gateways/stripe.gateway',
      'StripeGateway',
    ),
    RazorpayService: () => RazorpayService,
    RazorpaySettlementService: () => RazorpaySettlementService,
    OnlineStripeIntentDto: () => OnlineStripeIntentDto,
  });
}
