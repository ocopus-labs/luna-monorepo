import { ServiceUnavailableException } from '@nestjs/common';
import {
  assertGatewayChargesCurrency,
  fromGatewayMinorUnits,
  gatewayChargesCurrency,
  gatewayMinorExponent,
  stripeReceivedAmount,
  toGatewayMinorUnits,
  type MinorUnitGateway,
} from './gateway-minor-unit.util';

/**
 * CH-1c: Razorpay and Stripe amounts in each currency's smallest unit, one
 * table for the charge, its settlement and its refund.
 */

const GATEWAYS: MinorUnitGateway[] = ['razorpay', 'stripe'];

describe('gatewayMinorExponent', () => {
  it.each(GATEWAYS)('%s: INR 2, JPY 0, KWD 3, unknown/absent 2', (g) => {
    expect(gatewayMinorExponent(g, 'INR')).toBe(2);
    expect(gatewayMinorExponent(g, 'inr')).toBe(2);
    expect(gatewayMinorExponent(g, 'JPY')).toBe(0);
    expect(gatewayMinorExponent(g, 'KRW')).toBe(0);
    expect(gatewayMinorExponent(g, 'KWD')).toBe(3);
    expect(gatewayMinorExponent(g, 'BHD')).toBe(3);
    expect(gatewayMinorExponent(g, 'USD')).toBe(2);
    expect(gatewayMinorExponent(g, null)).toBe(2);
    expect(gatewayMinorExponent(g, undefined)).toBe(2);
  });

  it('Razorpay follows ISO 4217 (ISK and UGX zero-decimal, MGA 2)', () => {
    expect(gatewayMinorExponent('razorpay', 'ISK')).toBe(0);
    expect(gatewayMinorExponent('razorpay', 'UGX')).toBe(0);
    expect(gatewayMinorExponent('razorpay', 'MGA')).toBe(2);
  });

  it("Stripe's documented exceptions: ISK/UGX as two-decimal (…00), MGA zero-decimal", () => {
    expect(gatewayMinorExponent('stripe', 'ISK')).toBe(2);
    expect(gatewayMinorExponent('stripe', 'UGX')).toBe(2);
    expect(gatewayMinorExponent('stripe', 'MGA')).toBe(0);
    expect(toGatewayMinorUnits('stripe', 5, 'ISK')).toBe(500);
    expect(toGatewayMinorUnits('stripe', 500, 'MGA')).toBe(500);
  });

  it('Stripe ISK/UGX always end in 00 (whole units), even from a fractional balance', () => {
    expect(toGatewayMinorUnits('stripe', 1199.5, 'ISK')).toBe(120000);
    expect(toGatewayMinorUnits('stripe', 1199.4, 'UGX')).toBe(119900);
    expect(toGatewayMinorUnits('stripe', 1199.5, 'ISK') % 100).toBe(0);
    expect(toGatewayMinorUnits('stripe', 499.5, 'MGA')).toBe(500);
    // Settlement reads them back in whole units.
    expect(fromGatewayMinorUnits('stripe', 120000, 'ISK')).toBe(1200);
  });
});

describe('toGatewayMinorUnits / fromGatewayMinorUnits', () => {
  it.each(GATEWAYS)('%s: INR, JPY, KWD charge and settle round trip', (g) => {
    expect(toGatewayMinorUnits(g, 123.45, 'INR')).toBe(12345);
    expect(fromGatewayMinorUnits(g, 12345, 'INR')).toBe(123.45);
    expect(toGatewayMinorUnits(g, 1200, 'JPY')).toBe(1200);
    expect(fromGatewayMinorUnits(g, 1200, 'JPY')).toBe(1200);
    expect(toGatewayMinorUnits(g, 3.25, 'KWD')).toBe(3250);
    expect(fromGatewayMinorUnits(g, 3250, 'KWD')).toBe(3.25);
  });

  it.each(GATEWAYS)(
    '%s: a three-decimal amount from 2-decimal order money always ends in 0 (Stripe requires it)',
    (g) => {
      for (const amount of [0.01, 0.1, 3.25, 19.99, 1234.56]) {
        expect(toGatewayMinorUnits(g, amount, 'KWD') % 10).toBe(0);
      }
    },
  );

  it('rounds half-up in Decimal (a fractional yen balance rounds to the nearest yen)', () => {
    expect(toGatewayMinorUnits('stripe', 1199.5, 'JPY')).toBe(1200);
    expect(toGatewayMinorUnits('razorpay', 1199.49, 'JPY')).toBe(1199);
    expect(toGatewayMinorUnits('stripe', 1.005, 'INR')).toBe(101);
  });

  it.each(GATEWAYS)(
    '%s: INR is byte-identical to the old Math.round(x * 100) and n / 100 for every 2-decimal amount',
    (g) => {
      // Every paisa value up to ₹2,000, then a stride up to ₹1 crore.
      const values: number[] = [];
      for (let p = 0; p <= 200_000; p += 1) values.push(p);
      for (let p = 200_000; p <= 1_000_000_000; p += 9_973) values.push(p);
      const differs = values.filter((paise) => {
        const rupees = paise / 100;
        return (
          toGatewayMinorUnits(g, rupees, 'INR') !== Math.round(rupees * 100) ||
          !Object.is(fromGatewayMinorUnits(g, paise, 'INR'), paise / 100)
        );
      });
      expect(differs).toEqual([]);
    },
  );

  it('stripeReceivedAmount reads an intent back in major units (INR, JPY, KWD)', () => {
    expect(
      stripeReceivedAmount({ amountReceived: 12345, currency: 'INR' }),
    ).toBe(123.45);
    expect(
      stripeReceivedAmount({ amountReceived: 1200, currency: 'JPY' }),
    ).toBe(1200);
    expect(
      stripeReceivedAmount({ amountReceived: 3250, currency: 'KWD' }),
    ).toBe(3.25);
  });

  it('settlement reads never throw, even for a currency the gateway cannot charge', () => {
    expect(fromGatewayMinorUnits('stripe', 1000, 'IQD')).toBe(1);
    expect(fromGatewayMinorUnits('razorpay', Number.NaN, 'INR')).toBe(0);
  });
});

describe('currencies a gateway cannot charge', () => {
  it.each([
    ['razorpay', 'LYD'],
    ['razorpay', 'CLF'],
    ['razorpay', 'UYW'],
    ['stripe', 'IQD'],
    ['stripe', 'LYD'],
    ['stripe', 'CLF'],
  ] as const)(
    '%s refuses %s with PAYMENTS_UNAVAILABLE (never a guessed exponent)',
    (g, currency) => {
      expect(gatewayChargesCurrency(g, currency)).toBe(false);
      for (const call of [
        () => assertGatewayChargesCurrency(g, currency),
        () => toGatewayMinorUnits(g, 10, currency),
      ]) {
        let err: unknown;
        try {
          call();
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(ServiceUnavailableException);
        expect(
          (err as ServiceUnavailableException).getResponse(),
        ).toMatchObject({ code: 'PAYMENTS_UNAVAILABLE' });
      }
    },
  );

  it('Razorpay charges IQD (three-decimal); both charge INR, JPY, KWD, USD', () => {
    expect(gatewayChargesCurrency('razorpay', 'IQD')).toBe(true);
    expect(toGatewayMinorUnits('razorpay', 1.5, 'IQD')).toBe(1500);
    for (const g of GATEWAYS) {
      for (const c of ['INR', 'JPY', 'KWD', 'USD', null]) {
        expect(gatewayChargesCurrency(g, c)).toBe(true);
      }
    }
  });
});
