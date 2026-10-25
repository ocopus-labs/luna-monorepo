import { calculateCommissions } from './commission.calculator';
import { commissionReversals } from './commission-reversal';

const row = (over: Record<string, unknown> = {}) => ({
  businessUserId: 'bu-1',
  orderLineId: 'l-1',
  menuItemId: 'm-1',
  itemName: 'Kurta',
  basisAmount: 3000,
  rateType: 'percentage',
  rateValue: 3,
  amount: 90,
  currency: 'INR',
  source: 'staff',
  salesReturnId: null as string | null,
  ...over,
});

describe('commissionReversals (RX-20)', () => {
  it('reverses pro rata to the units, piece by piece adding up to what was earned', () => {
    const earned = row({ amount: 100, basisAmount: 1000 });
    const first = commissionReversals(
      [earned],
      [{ orderLineId: 'l-1', lineQuantity: 3, quantityBefore: 0, quantity: 1 }],
    );
    expect(first).toEqual([
      expect.objectContaining({ amount: -33.33, basisAmount: -333.33 }),
    ]);
    const second = commissionReversals(
      [
        earned,
        row({ amount: -33.33, basisAmount: -333.33, salesReturnId: 'r-1' }),
      ],
      [{ orderLineId: 'l-1', lineQuantity: 3, quantityBefore: 1, quantity: 1 }],
    );
    expect(second[0]).toMatchObject({ amount: -33.34, basisAmount: -333.34 });
    const last = commissionReversals(
      [
        earned,
        row({ amount: -33.33, basisAmount: -333.33, salesReturnId: 'r-1' }),
        row({ amount: -33.34, basisAmount: -333.34, salesReturnId: 'r-2' }),
      ],
      [{ orderLineId: 'l-1', lineQuantity: 3, quantityBefore: 2, quantity: 1 }],
    );
    expect(last[0]).toMatchObject({ amount: -33.33, basisAmount: -333.33 });
  });

  it('reverses each member on the line on their own; other lines are untouched', () => {
    const out = commissionReversals(
      [
        row(),
        row({ businessUserId: 'bu-2', amount: 30 }),
        row({ orderLineId: 'l-2' }),
      ],
      [{ orderLineId: 'l-1', lineQuantity: 1, quantityBefore: 0, quantity: 1 }],
    );
    expect(out.map((r) => [r.businessUserId, r.orderLineId, r.amount])).toEqual(
      [
        ['bu-1', 'l-1', -90],
        ['bu-2', 'l-1', -30],
      ],
    );
  });

  it('rows earned before RX-20 (no line) are never reversed', () => {
    expect(
      commissionReversals(
        [row({ orderLineId: null })],
        [
          {
            orderLineId: 'l-1',
            lineQuantity: 1,
            quantityBefore: 0,
            quantity: 1,
          },
        ],
      ),
    ).toEqual([]);
  });
});

describe('calculateCommissions: category rate (RX-20)', () => {
  const line = {
    menuItemId: 'm-1',
    name: 'Kurta',
    amount: 1000,
    quantity: 2,
    staffId: 'bu-1',
    orderLineId: 'l-1',
  };
  const staffRates = { 'bu-1': { type: 'percentage' as const, value: 2 } };

  it('item rate > category rate > member rate', () => {
    expect(
      calculateCommissions({
        staffRates,
        lines: [{ ...line, categoryRate: { type: 'percentage', value: 5 } }],
      })[0],
    ).toMatchObject({ source: 'category', amount: 50, orderLineId: 'l-1' });
    expect(
      calculateCommissions({
        staffRates,
        lines: [
          {
            ...line,
            serviceRate: { type: 'flat', value: 10 },
            categoryRate: { type: 'percentage', value: 5 },
          },
        ],
      })[0],
    ).toMatchObject({ source: 'service', amount: 20 });
    expect(
      calculateCommissions({ staffRates, lines: [line] })[0],
    ).toMatchObject({ source: 'staff', amount: 20 });
  });

  it('a category rate of 0 earns nothing (it does not fall through to the member)', () => {
    expect(
      calculateCommissions({
        staffRates,
        lines: [{ ...line, categoryRate: { type: 'percentage', value: 0 } }],
      }),
    ).toEqual([]);
  });
});
