import { Prisma } from '@prisma/client';
import { ServiceUnavailableException } from '@nestjs/common';
import { currencyMinorExponent } from './currency-minor-unit.util';
import { roundMoney } from './order-payment.util';

/**
 * Gateway minor units (CH-1c). Razorpay and Stripe take amounts in "the
 * smallest currency unit", which is the ISO 4217 exponent for almost every
 * code (`currency-minor-unit.util.ts`) — but not quite all of them, and
 * neither gateway charges every ISO code. A fixed ×100 / ÷100 charged a yen
 * order 100× too much and a Kuwaiti dinar order 10× too little; the charge,
 * its settlement and its refund now all go through this one table so they
 * agree.
 *
 * Sources (checked 2026-10-28):
 * - Razorpay, "Supported currencies": exponent 0 for BIF CLP DJF GNF ISK JPY
 *   KMF KRW PYG RWF UGX VND VUV XAF XOF XPF; exponent 3 for BHD IQD JOD KWD
 *   OMR TND; 2 for the rest — the ISO exponents. LYD and the units of account
 *   (CLF, UYI, UYW) are not offered.
 * - Stripe, "Supported currencies": zero-decimal BIF CLP DJF GNF JPY KMF KRW
 *   MGA PYG RWF UGX VND VUV XAF XOF XPF, but ISK and UGX "must be represented
 *   as a two-decimal value where the decimal amount is always 00"; MGA is
 *   zero-decimal though ISO gives it 2. Three-decimal BHD JOD KWD OMR TND
 *   (amount divisible by 10: always true here, order money is stored to 2
 *   decimals). IQD, LYD, CLF, UYI and UYW are not presentment currencies.
 *
 * Storage limits (documented, not migrated): order, payment and refund money
 * is `Decimal(10,2)`, so a three-decimal currency is only ever charged in
 * whole hundredths (KWD 3.25 → 3250 fils, never 3.255). Order totals are
 * not yet rounded to the currency's exponent at pricing time, so a
 * zero-decimal order whose tax left a fraction is charged the half-up whole
 * unit: ¥1,199.50 → ¥1,200 (settlement flags the ¥0.50 over as
 * `refundRequired`), ¥1,199.40 → ¥1,199 (the order stays `partial` with
 * ¥0.40 due). Rounding totals at pricing is the real fix (follow-up).
 */
export type MinorUnitGateway = 'razorpay' | 'stripe';

/** Where a gateway's exponent differs from ISO 4217. */
const EXPONENT_OVERRIDES: Readonly<
  Record<MinorUnitGateway, Readonly<Record<string, number>>>
> = {
  razorpay: {},
  stripe: { ISK: 2, UGX: 2, MGA: 0 },
};

/**
 * ISO codes the gateway cannot charge (the ones the ISO table knows an
 * exponent for but the gateway's own table does not list). Refused up front
 * rather than sent with a guessed exponent.
 */
const NOT_CHARGEABLE: Readonly<Record<MinorUnitGateway, ReadonlySet<string>>> =
  {
    razorpay: new Set(['LYD', 'CLF', 'UYI', 'UYW']),
    stripe: new Set(['IQD', 'LYD', 'CLF', 'UYI', 'UYW']),
  };

/** The message every online-payment refusal shows the guest. */
const PAYMENTS_UNAVAILABLE_MESSAGE =
  "Online payment isn't available for this restaurant right now. Please contact the restaurant.";

const normalize = (currency: string | null | undefined): string =>
  String(currency || 'INR').toUpperCase();

/** The exponent a gateway uses for a currency: INR 2, JPY 0, KWD 3. */
export function gatewayMinorExponent(
  gateway: MinorUnitGateway,
  currency: string | null | undefined,
): number {
  const code = normalize(currency);
  return EXPONENT_OVERRIDES[gateway][code] ?? currencyMinorExponent(code);
}

/** Whether this gateway can charge an amount in this currency at all. */
export function gatewayChargesCurrency(
  gateway: MinorUnitGateway,
  currency: string | null | undefined,
): boolean {
  return !NOT_CHARGEABLE[gateway].has(normalize(currency));
}

/**
 * Refuse, before anything is started or sent, a charge the gateway can't
 * take in this currency: the same 503 PAYMENTS_UNAVAILABLE a business
 * without keys gets, never a mis-scaled charge.
 */
export function assertGatewayChargesCurrency(
  gateway: MinorUnitGateway,
  currency: string | null | undefined,
): void {
  if (!gatewayChargesCurrency(gateway, currency)) {
    throw new ServiceUnavailableException({
      code: 'PAYMENTS_UNAVAILABLE',
      message: PAYMENTS_UNAVAILABLE_MESSAGE,
    });
  }
}

/**
 * A major-unit amount (₹123.45, ¥1,200, KWD 3.25) in what the gateway calls
 * its smallest unit (12345, 1200, 3250), rounded half-up in Decimal. Throws
 * PAYMENTS_UNAVAILABLE for a currency the gateway can't charge. INR stays
 * exactly ×100.
 */
export function toGatewayMinorUnits(
  gateway: MinorUnitGateway,
  amount: number,
  currency: string | null | undefined,
): number {
  assertGatewayChargesCurrency(gateway, currency);
  const target = gatewayMinorExponent(gateway, currency);
  // Round at the finer of the two only as far as the currency really goes:
  // Stripe's ISK is whole krónur written ×100, so 1,199.50 ISK is 120000
  // (never 119950, which Stripe refuses), and its MGA is whole ariary.
  const precision = Math.min(target, currencyMinorExponent(currency));
  const ten = new Prisma.Decimal(10);
  return new Prisma.Decimal(String(Number(amount) || 0))
    .times(ten.pow(precision))
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
    .times(ten.pow(target - precision))
    .toNumber();
}

/**
 * A gateway smallest-unit amount back in major units, for settlement and
 * alerts. Never throws: the money was already taken, so it is always read.
 */
export function fromGatewayMinorUnits(
  gateway: MinorUnitGateway,
  minor: number,
  currency: string | null | undefined,
): number {
  return new Prisma.Decimal(String(Number(minor) || 0))
    .dividedBy(
      new Prisma.Decimal(10).pow(gatewayMinorExponent(gateway, currency)),
    )
    .toNumber();
}

/**
 * What a Stripe PaymentIntent received, in major units of its currency as
 * money is stored (to the paisa): the same table the intent was created
 * with, so a charge and its settlement agree.
 */
export function stripeReceivedAmount(intent: {
  amountReceived: number;
  currency: string | null | undefined;
}): number {
  return roundMoney(
    fromGatewayMinorUnits('stripe', intent.amountReceived, intent.currency),
  );
}
