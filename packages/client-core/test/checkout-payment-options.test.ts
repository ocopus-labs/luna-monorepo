import { describe, expect, it } from 'vitest';
import { checkoutPaymentOptions, parseStoreConfig } from '../src/storefront/model';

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
