import { orderLoyaltyFrom, orderLoyaltyLine } from './order-loyalty';

/** CQ-26 (CE-6): the receipt's "Points earned · Balance" line. */
describe('orderLoyaltyFrom', () => {
  it('is null when the bill earned nothing', () => {
    expect(orderLoyaltyFrom([])).toBeNull();
    expect(orderLoyaltyFrom([{ points: 0, balance: 40 }])).toBeNull();
  });

  it('adds the base earn and a promotion bonus; the balance after both', () => {
    expect(
      orderLoyaltyFrom([
        { points: 5, balance: 47 },
        { points: 24, balance: 42 },
      ]),
    ).toEqual({ pointsEarned: 29, pointsBalance: 47 });
  });
});

describe('orderLoyaltyLine', () => {
  it('reads only this business and order, earn rows only', async () => {
    const findMany = jest.fn().mockResolvedValue([{ points: 24, balance: 37 }]);
    const line = await orderLoyaltyLine(
      { loyaltyTransaction: { findMany } } as never,
      'biz-1',
      'order-1',
    );
    expect(line).toEqual({ pointsEarned: 24, pointsBalance: 37 });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'biz-1', orderId: 'order-1', type: 'earn' },
      }),
    );
  });
});
