import { priceOrder, toPricingLines } from '@ocopus/domain';
import { cartServiceCharge } from './customer-cart-pricing';

/**
 * QA P0-4: a QR table order is dine-in, so it takes the service charge a POS
 * dine-in order takes; online takeaway / delivery takes none. Both go through
 * `priceOrder` with the order type, the one place the rule lives.
 */
describe('cartServiceCharge (QA P0-4)', () => {
  const settings = { taxRate: 5, serviceCharge: 10 };
  const lines = toPricingLines([
    { id: 'l1', name: 'Paneer Tikka', totalPrice: 295, taxRate: 5 },
    { id: 'l2', name: 'Lassi', totalPrice: 90, taxRate: 5 },
  ]);
  const tax = {
    mode: 'regime' as const,
    regime: 'gst_india' as const,
    regionCode: '27',
  };

  it('a QR table cart prices exactly like a POS dine-in cart', () => {
    const qr = priceOrder({
      lines,
      ...cartServiceCharge(settings, 'dine_in'),
      tax,
    });
    const pos = priceOrder({
      lines,
      serviceChargeRate: 10,
      orderType: 'dine_in',
      tax,
    });
    expect(qr).toEqual(pos);
    expect(qr.serviceCharge).toBe(38.5);
    expect(qr.serviceChargeRate).toBe(10);
  });

  it('an online cart takes no service charge', () => {
    const online = priceOrder({
      lines,
      ...cartServiceCharge(settings, 'online'),
      tax,
    });
    expect(online.serviceCharge).toBe(0);
    expect(online.serviceChargeRate).toBeUndefined();
    // 385 + CGST 9.63 + SGST 9.63 (each head rounded on its own).
    expect(online.total).toBe(404.26);
  });

  it('no service charge configured: nothing to pass', () => {
    expect(cartServiceCharge({ taxRate: 5 }, 'dine_in')).toEqual({
      orderType: 'dine_in',
    });
    expect(
      cartServiceCharge(
        { serviceCharge: { type: 'percentage', value: 7 } },
        'dine_in',
      ),
    ).toEqual({
      serviceChargeRate: 7,
      orderType: 'dine_in',
    });
  });
});
