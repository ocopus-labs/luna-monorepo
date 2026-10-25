// RX-21: a return gives back what the line was sold for after its schemes.
// A set's saving (buy 1 get 1) is shared by every unit of the set, so the
// "free" unit and the paid one each refund their own share, and both
// together refund exactly what the customer paid.
import { priceOrder, toPricingLines, withLinePromotions } from '@ocopus/domain';
import { orderLineValues, returnValueFor } from './returns';

const tax = {
  mode: 'regime' as const,
  regime: 'gst_india' as const,
  regionCode: '29',
};
const B1G1 = {
  id: 'p-b1g1',
  name: 'Buy 1 get 1',
  kind: 'buy_x_get_y' as const,
  buyQty: 1,
  getQty: 1,
};

function sale() {
  const lines = [
    {
      id: 'kurta',
      name: 'Kurta',
      menuItemId: 'm-kurta',
      totalPrice: 1500,
      quantity: 1,
      taxRate: 5,
      taxCode: '6211',
    },
    {
      id: 'tee',
      name: 'Tee',
      menuItemId: 'm-tee',
      totalPrice: 999,
      quantity: 1,
      taxRate: 5,
      taxCode: '61091000',
    },
  ];
  const pricing = priceOrder({
    lines: toPricingLines(lines),
    tax,
    promotions: [B1G1],
  });
  const items = withLinePromotions(lines, pricing.promotionLines);
  return { pricing, items };
}

describe('RX-21: returns after a scheme', () => {
  it('values each line at its share of what was paid (the free unit included)', () => {
    const { pricing, items } = sale();
    expect(pricing.total).toBe(1575);
    const values = orderLineValues(items, pricing);
    const kurta = values.get('kurta');
    const tee = values.get('tee');
    expect(kurta.taxable).toBe(900.36);
    expect(tee.taxable).toBe(599.64);
    // Returning the "free" tee refunds its share; both refund the bill.
    const teeBack = returnValueFor(tee, 1, { quantity: 0, taxable: 0, tax: 0 });
    const kurtaBack = returnValueFor(kurta, 1, {
      quantity: 0,
      taxable: 0,
      tax: 0,
    });
    expect(teeBack.total).toBe(629.62);
    expect(Math.round((teeBack.total + kurtaBack.total) * 100) / 100).toBe(
      1575,
    );
  });

  it('without a tax breakdown (flat rate) the scheme shares still come off', () => {
    const lines = [
      {
        id: 'kurta',
        name: 'Kurta',
        menuItemId: 'm-kurta',
        totalPrice: 1500,
        quantity: 1,
        taxRate: 0,
      },
      {
        id: 'tee',
        name: 'Tee',
        menuItemId: 'm-tee',
        totalPrice: 999,
        quantity: 1,
        taxRate: 0,
      },
    ];
    const pricing = priceOrder({
      lines: toPricingLines(lines),
      tax: { mode: 'flat' },
      promotions: [B1G1],
    });
    const items = withLinePromotions(lines, pricing.promotionLines);
    const values = orderLineValues(items, pricing);
    expect(values.get('kurta').total).toBe(900.36);
    expect(values.get('tee').total).toBe(599.64);
  });
});
