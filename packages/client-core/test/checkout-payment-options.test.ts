import { describe, expect, it } from 'vitest';
import { checkoutPaymentOptions, parseStoreConfig, paysInPerson } from '../src/storefront/model';

/** The storefront config as `GET /public/order-online/:slug/config` sends it. */
const config = (
  acceptedPaymentMethods: string[],
  razorpay: Record<string, unknown> = { enabled: true, keyId: 'rzp_test_qa', mode: 'test' },
  dodo = false,
) =>
  parseStoreConfig({
    business: { id: 'b', name: 'The Kitchen', slug: 'kitchen' },
    onlineOrdering: { acceptsTakeaway: true, acceptedPaymentMethods },
    paymentGateways: { razorpay, dodo: { enabled: dodo } },
  });

const values = (c: ReturnType<typeof config>, delivery = false) =>
  checkoutPaymentOptions(c, delivery).map((o) => o.value);

describe('checkoutPaymentOptions', () => {
  it('offers Pay online when the owner accepts `online` and has their own Razorpay keys', () => {
    const opts = checkoutPaymentOptions(config(['cash', 'online']), false);
    expect(opts.map((o) => o.value)).toEqual(['razorpay', 'cash']);
    expect(opts[0]).toMatchObject({ label: 'Pay online', description: 'UPI, cards and netbanking · test mode' });
    expect(opts[1]).toMatchObject({ label: 'Pay at pickup' });
  });

  it('says live keys plainly and names delivery for cash', () => {
    const opts = checkoutPaymentOptions(
      config(['online', 'cash'], { enabled: true, keyId: 'rzp_live_qa', mode: 'live' }),
      true,
    );
    expect(opts[0]!.description).toBe('UPI, cards and netbanking');
    expect(opts[1]!.label).toBe('Pay on delivery');
  });

  it('hides Pay online without the business’s own connected keys', () => {
    expect(values(config(['cash', 'online'], { enabled: false, keyId: 'rzp_test_qa' }))).toEqual(['cash']);
    expect(values(config(['cash', 'online'], { enabled: true, keyId: null }))).toEqual(['cash']);
    expect(values(config(['cash', 'online'], {}))).toEqual(['cash']);
  });

  it('hides Pay online when the owner does not accept online payment', () => {
    expect(values(config(['cash']))).toEqual(['cash']);
  });

  it('does not treat `online` as the platform (Dodo) checkout', () => {
    expect(values(config(['online'], {}, true))).toEqual([]);
  });
});

describe('CQ-15: UPI on pickup at checkout', () => {
  it('offers UPI at pickup next to cash, without a gateway', () => {
    const opts = checkoutPaymentOptions(config(['cash', 'upi'], {}), false);
    expect(opts.map((o) => o.value)).toEqual(['cash', 'upi']);
    expect(opts[0]).toMatchObject({ label: 'Pay at pickup', description: 'Cash to the restaurant' });
    expect(opts[1]).toMatchObject({ label: 'UPI at pickup' });
  });

  it('names delivery for UPI and offers it alone', () => {
    const opts = checkoutPaymentOptions(config(['upi'], {}), true);
    expect(opts).toHaveLength(1);
    expect(opts[0]).toMatchObject({ value: 'upi', label: 'UPI on delivery' });
  });

  it('keeps "cash or UPI" wording when UPI is not its own choice', () => {
    expect(checkoutPaymentOptions(config(['cash'], {}), false)[0]!.description).toBe(
      'Cash or UPI to the restaurant',
    );
  });

  it('offers Card at pickup / on delivery when the owner accepts card', () => {
    const pickup = checkoutPaymentOptions(config(['cash', 'upi', 'card'], {}), false);
    expect(pickup.map((o) => o.value)).toEqual(['cash', 'upi', 'card']);
    expect(pickup[2]).toMatchObject({ label: 'Card at pickup' });
    expect(checkoutPaymentOptions(config(['card'], {}), true)).toEqual([
      expect.objectContaining({ value: 'card', label: 'Card on delivery' }),
    ]);
    expect(values(config(['cash'], {}))).not.toContain('card');
  });

  it('cash, UPI and card are placed now and paid in person; gateways are paid now', () => {
    expect(paysInPerson('cash')).toBe(true);
    expect(paysInPerson('upi')).toBe(true);
    expect(paysInPerson('card')).toBe(true);
    expect(paysInPerson('razorpay')).toBe(false);
    expect(paysInPerson('dodo')).toBe(false);
  });
});
