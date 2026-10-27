import { sumMoney } from './order-payment.util';

describe('sumMoney (CH-1b)', () => {
  it('adds without float dust', () => {
    expect(0.1 + 0.7).not.toBe(0.8);
    expect(sumMoney([0.1, 0.7])).toBe(0.8);
    expect(sumMoney([0.1, 0.2])).toBe(0.3);
    expect(sumMoney([33.33, 33.33, 33.34])).toBe(100);
  });

  it('rounds the exact sum half-up to the paisa', () => {
    expect(sumMoney([1.005])).toBe(1.01);
    expect(sumMoney([0.125, 0.0])).toBe(0.13);
  });

  it('subtracts negative amounts (a coupon off the items)', () => {
    expect(sumMoney([100.1, 99.9, -0.3])).toBe(199.7);
  });

  it('is 0 for no amounts and treats a non-number as 0', () => {
    expect(sumMoney([])).toBe(0);
    expect(sumMoney([Number.NaN, 5])).toBe(5);
  });
});
