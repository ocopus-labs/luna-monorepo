// CH-FX2: a discount share that can't be read (NaN, ∞) is refused by the
// STAFF cap check, never passed (it was written "not above", so NaN passed).
jest.mock('@ocopus/domain', () => {
  const actual =
    jest.requireActual<typeof import('@ocopus/domain')>('@ocopus/domain');
  return {
    ...actual,
    offlineDiscountFigures: jest.fn(actual.offlineDiscountFigures),
  };
});

import { ForbiddenException } from '@nestjs/common';
import { offlineDiscountFigures } from '@ocopus/domain';
import type { OrderItem } from '../interfaces';
import { assertLineDiscountShareKept } from './line-discount-share';

const figures = offlineDiscountFigures as jest.MockedFunction<
  typeof offlineDiscountFigures
>;

const line = (
  id: string,
  totalPrice: number,
  discount?: number,
): OrderItem => ({
  id,
  menuItemId: 'm-1',
  name: id,
  quantity: 1,
  basePrice: totalPrice,
  totalPrice,
  status: 'pending',
  ...(discount && {
    lineDiscount: { type: 'fixed', value: discount, amount: discount },
  }),
});

const STAFF = { role: 'staff', userId: 'u-staff' };
const MANAGER = { role: 'manager', userId: 'u-mgr' };

// ₹10 off ₹100 (10%) before, ₹10 off ₹50 (20%) after: within the cap.
const before = [line('i-1', 50, 10), line('i-2', 50)];
const after = [line('i-1', 50, 10)];

afterEach(() => figures.mockClear());

describe('assertLineDiscountShareKept: unreadable shares (CH-FX2)', () => {
  it('a readable share within the cap passes', () => {
    expect(() =>
      assertLineDiscountShareKept(before, after, null, STAFF),
    ).not.toThrow();
  });

  it.each([NaN, Infinity])('a share of %s after the edit is refused', (bad) => {
    figures.mockReturnValueOnce({ percent: bad, amount: 10 });
    expect(() =>
      assertLineDiscountShareKept(before, after, null, STAFF),
    ).toThrow(ForbiddenException);
  });

  it('an unreadable share before the edit grandfathers nothing above the cap', () => {
    // After: 40% (above the cap); before: NaN.
    figures
      .mockReturnValueOnce({ percent: 40, amount: 20 })
      .mockReturnValueOnce({ percent: NaN, amount: 0 });
    let err: unknown;
    try {
      assertLineDiscountShareKept(before, after, null, STAFF);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: 'DISCOUNT_REQUIRES_MANAGER',
    });
  });

  it('a manager is never checked', () => {
    figures.mockReturnValue({ percent: NaN, amount: 0 });
    expect(() =>
      assertLineDiscountShareKept(before, after, null, MANAGER),
    ).not.toThrow();
    expect(figures).not.toHaveBeenCalled();
    figures.mockReset();
  });
});
