import { Prisma } from '@prisma/client';
import {
  bestPromotion,
  checkRedemption,
  computeEarnPoints,
  couponDiscount,
  deliveryFeeShare,
  earnBase,
  loyaltyRefundFraction,
  meetsCouponMinimum,
  redemptionCap,
  redemptionValue,
  refundFraction,
  releasedPointsFor,
  tierFor,
  tiersAreOrdered,
  type PromotionLike,
} from './index';

/**
 * The pure loyalty and coupon arithmetic (customers-brief §8, §12.1).
 *
 * What this proves, with numbers whose right answer is known:
 *  - The redemption cap is `maxPctOfBill`% of the DISCOUNTED subtotal, in
 *    points at the rate, and never more than the balance (D6).
 *  - Money is exact to the paisa (no float `0.1 * 3 = 0.30000000000000004`),
 *    and points are floored, never rounded up in the customer's favour.
 *  - The earn base excludes the coupon discount AND the points redeemed, so a
 *    customer never earns on money they didn't pay (V-06).
 *  - Refund shares cap at 1 and released points floor, so a refund never
 *    gives back more than was redeemed.
 *  - Promotions don't stack: the single largest extra wins (D13).
 *  - Tiers start at 0, strictly increase, and an account never moves down.
 *  - A coupon never discounts more than the subtotal.
 */

describe('redemptionValue', () => {
  it('500 points at ₹0.10 is ₹50', () => {
    expect(redemptionValue(500, 0.1)).toBe(50);
  });

  it('is exact to the paisa (3 × 0.1 is 0.3, not float noise)', () => {
    expect(redemptionValue(3, 0.1)).toBe(0.3);
    expect(redemptionValue(7, 0.15)).toBe(1.05);
  });

  it.each([
    [0, 0.1],
    [-5, 0.1],
    [1.5, 0.1],
    [100, 0],
    [100, -1],
  ])('values %p points at %p as 0', (points, rate) => {
    expect(redemptionValue(points, rate)).toBe(0);
  });
});

describe('redemptionCap', () => {
  it('50% of ₹60 at ₹0.10 a point caps at 300 points / ₹30', () => {
    expect(
      redemptionCap({
        balance: 10_000,
        discountedSubtotal: 60,
        rate: 0.1,
        maxPctOfBill: 50,
      }),
    ).toEqual({ maxPoints: 300, maxValue: 30, capValue: 30 });
  });

  it('never exceeds the balance', () => {
    expect(
      redemptionCap({
        balance: 120,
        discountedSubtotal: 60,
        rate: 0.1,
        maxPctOfBill: 50,
      }),
    ).toEqual({ maxPoints: 120, maxValue: 12, capValue: 30 });
  });

  it('floors to whole points: 50% of ₹60.05 at ₹0.10 is 300 points, not 301', () => {
    const cap = redemptionCap({
      balance: 10_000,
      discountedSubtotal: 60.05,
      rate: 0.1,
      maxPctOfBill: 50,
    });
    // cap value ₹30.025 → ₹30.03 (2 dp); 30.03 / 0.1 = 300.3 → 300
    expect(cap.maxPoints).toBe(300);
    expect(cap.maxValue).toBe(30);
  });

  it('a zero rate or an empty bill allows nothing', () => {
    expect(
      redemptionCap({
        balance: 500,
        discountedSubtotal: 60,
        rate: 0,
        maxPctOfBill: 50,
      }).maxPoints,
    ).toBe(0);
    expect(
      redemptionCap({
        balance: 500,
        discountedSubtotal: 0,
        rate: 0.1,
        maxPctOfBill: 50,
      }).maxPoints,
    ).toBe(0);
  });

  it('clamps the percentage to 0–100', () => {
    expect(
      redemptionCap({
        balance: 99_999,
        discountedSubtotal: 60,
        rate: 0.1,
        maxPctOfBill: 150,
      }).capValue,
    ).toBe(60);
  });
});

describe('checkRedemption', () => {
  const bill = {
    balance: 800,
    discountedSubtotal: 1000,
    rate: 0.1,
    maxPctOfBill: 50,
    minimumRedemption: 100,
  };

  it('redeeming 500 on a ₹1,000 bill is allowed (₹50, under the ₹500 cap)', () => {
    expect(checkRedemption(500, bill)).toBeNull();
    expect(redemptionValue(500, bill.rate)).toBe(50);
  });

  it('refuses below the minimum', () => {
    expect(checkRedemption(99, bill)).toEqual({
      code: 'LOYALTY_BELOW_MINIMUM_REDEMPTION',
      minimum: 100,
    });
  });

  it('treats a 0 minimum as 1 (no zero-point redemptions)', () => {
    expect(checkRedemption(0, { ...bill, minimumRedemption: 0 })).toEqual({
      code: 'LOYALTY_BELOW_MINIMUM_REDEMPTION',
      minimum: 1,
    });
  });

  it('refuses more than the balance', () => {
    expect(checkRedemption(801, bill)).toEqual({
      code: 'LOYALTY_INSUFFICIENT_POINTS',
      available: 800,
    });
  });

  it('refuses above the cap, reporting the cap', () => {
    expect(
      checkRedemption(301, {
        ...bill,
        balance: 10_000,
        discountedSubtotal: 60,
      }),
    ).toEqual({
      code: 'LOYALTY_REDEMPTION_CAP',
      maxPoints: 300,
      maxValue: 30,
      maxPctOfBill: 50,
    });
    expect(
      checkRedemption(300, {
        ...bill,
        balance: 10_000,
        discountedSubtotal: 60,
      }),
    ).toBeNull();
  });
});

describe('earnBase', () => {
  it('subtracts the coupon discount and the points redeemed', () => {
    expect(
      earnBase({
        subtotal: 1100,
        discountAmount: 50,
        loyaltyRedemption: { value: 50 },
      }),
    ).toBe(1000);
  });

  it('is exact to the paisa', () => {
    expect(earnBase({ subtotal: 100.3, discountAmount: 0.1 })).toBe(100.2);
  });

  it('never goes below zero', () => {
    expect(
      earnBase({
        subtotal: 100,
        discountAmount: 80,
        loyaltyRedemption: { value: 50 },
      }),
    ).toBe(0);
  });

  it('tolerates missing or null fields', () => {
    expect(earnBase({})).toBe(0);
    expect(earnBase({ subtotal: 250, loyaltyRedemption: null })).toBe(250);
    expect(earnBase({ subtotal: '250.50' })).toBe(250.5);
  });
});

describe('computeEarnPoints', () => {
  it('₹19.99 at 1 point/₹ ×1 is 19 (floored)', () => {
    expect(computeEarnPoints(19.99, 1, 1)).toBe(19);
  });

  it('Gold ×1.5 on ₹1,000 at 0.1 point/₹ is 150', () => {
    expect(computeEarnPoints(1000, 0.1, 1.5)).toBe(150);
    expect(computeEarnPoints(1000, 0.1, new Prisma.Decimal('1.5'))).toBe(150);
  });

  it.each([
    [19.99, 1999],
    [4.35, 435],
    [1.15, 115],
    [2.01, 201],
  ])(
    '₹%p at 100 points/₹ is %p, never one short from float noise',
    (amount, points) => {
      expect(computeEarnPoints(amount, 100, 1)).toBe(points);
    },
  );

  it('floors the multiplied fraction', () => {
    expect(computeEarnPoints(19.99, 100, 1.25)).toBe(2498); // 2498.75
    expect(computeEarnPoints(4.35, 100, 1.5)).toBe(652); // 652.5
  });

  it('earns nothing on zero or a negative amount', () => {
    expect(computeEarnPoints(0, 1, 2)).toBe(0);
    expect(computeEarnPoints(-50, 1, 1)).toBe(0);
  });

  it('defaults the multiplier to 1', () => {
    expect(computeEarnPoints(250, 1)).toBe(250);
  });
});

describe('refundFraction', () => {
  it('₹500 refunded on a ₹1,000 bill is 0.5', () => {
    expect(refundFraction(500, 1000)).toBe(0.5);
  });

  it('caps at 1 (a refund above the bill never reverses more than all)', () => {
    expect(refundFraction(1500, 1000)).toBe(1);
  });

  it('is 0 for nothing refunded or a bill points paid in full (total 0)', () => {
    expect(refundFraction(0, 1000)).toBe(0);
    expect(refundFraction(-10, 1000)).toBe(0);
    expect(refundFraction(100, 0)).toBe(0);
  });
});

describe('releasedPointsFor', () => {
  it('half of 500 is 250', () => {
    expect(releasedPointsFor(500, 0.5)).toBe(250);
  });

  it('floors: half of 333 is 166', () => {
    expect(releasedPointsFor(333, 0.5)).toBe(166);
    expect(releasedPointsFor(500, 0.3333)).toBe(166);
  });

  it('a full (or over-full) refund releases exactly what was redeemed', () => {
    expect(releasedPointsFor(500, 1)).toBe(500);
    expect(releasedPointsFor(500, 1.2)).toBe(500);
  });

  it('releases nothing for no points or no refund', () => {
    expect(releasedPointsFor(0, 0.5)).toBe(0);
    expect(releasedPointsFor(500, 0)).toBe(0);
  });
});

describe('bestPromotion', () => {
  const bonus50: PromotionLike = {
    id: 'p-bonus',
    name: '+50',
    type: 'bonus_points',
    bonusPoints: 50,
    multiplier: null,
  };
  const double: PromotionLike = {
    id: 'p-2x',
    name: 'Double points',
    type: 'multiplier',
    bonusPoints: null,
    multiplier: new Prisma.Decimal(2),
  };

  it('picks the larger single extra, never the sum', () => {
    // base 100: ×2 adds 100, +50 adds 50 → ×2 alone
    expect(bestPromotion([bonus50, double], 100, 1000)).toEqual({
      id: 'p-2x',
      name: 'Double points',
      extra: 100,
    });
    // base 30: ×2 adds 30, +50 adds 50 → +50 alone
    expect(bestPromotion([double, bonus50], 30, 300)).toEqual({
      id: 'p-bonus',
      name: '+50',
      extra: 50,
    });
  });

  it('floors a fractional multiplier extra', () => {
    const x15: PromotionLike = { ...double, id: 'p-15', multiplier: '1.5' };
    expect(bestPromotion([x15], 33, 330)?.extra).toBe(16); // 16.5
  });

  it('respects conditions.minOrderAmount against the earn base', () => {
    const bigOnly: PromotionLike = {
      ...double,
      conditions: { minOrderAmount: 2000 },
    };
    expect(bestPromotion([bigOnly], 100, 1999.99)).toBeNull();
    expect(bestPromotion([bigOnly], 100, 2000)?.extra).toBe(100);
    expect(bestPromotion([bigOnly, bonus50], 100, 1000)?.id).toBe('p-bonus');
  });

  it('ignores a multiplier of 1 or less, and a missing bonus', () => {
    expect(
      bestPromotion(
        [
          { ...double, multiplier: 1 },
          { ...double, multiplier: '0.5' },
          { ...bonus50, bonusPoints: null },
        ],
        100,
        1000,
      ),
    ).toBeNull();
  });

  it('is null when there is nothing to pick', () => {
    expect(bestPromotion([], 100, 1000)).toBeNull();
  });
});

describe('tiersAreOrdered', () => {
  const t = (name: string, minPoints: number, multiplier = 1) => ({
    name,
    minPoints,
    multiplier,
  });

  it('accepts the defaults, whatever order they arrive in', () => {
    expect(
      tiersAreOrdered([t('Silver', 0), t('Gold', 2000), t('Platinum', 5000)]),
    ).toBe(true);
    expect(
      tiersAreOrdered([t('Platinum', 5000), t('Silver', 0), t('Gold', 2000)]),
    ).toBe(true);
  });

  it.each([
    ['no tiers', []],
    ['the first tier not at 0', [t('Silver', 100), t('Gold', 2000)]],
    ['two tiers at one threshold', [t('Silver', 0), t('Gold', 0)]],
    [
      'a repeated threshold',
      [t('Silver', 0), t('Gold', 2000), t('Platinum', 2000)],
    ],
    [
      'duplicate names (case-insensitive)',
      [t('Silver', 0), t('silver ', 2000)],
    ],
    ['a blank name', [t('Silver', 0), t('  ', 2000)]],
    ['a multiplier below 0.01', [t('Silver', 0, 0)]],
    ['a multiplier above 10', [t('Silver', 0), t('Gold', 2000, 11)]],
  ])('rejects %s', (_label, tiers) => {
    expect(tiersAreOrdered(tiers)).toBe(false);
  });
});

describe('tierFor', () => {
  const silver = { id: 't-s', minPoints: 0 };
  const gold = { id: 't-g', minPoints: 2000 };
  const platinum = { id: 't-p', minPoints: 5000 };
  const tiers = [silver, gold, platinum];

  it('picks the highest tier the lifetime points qualify for', () => {
    expect(tierFor(tiers, 0, null)).toBe(silver);
    expect(tierFor(tiers, 1999, null)).toBe(silver);
    expect(tierFor(tiers, 2000, null)).toBe(gold);
    expect(tierFor(tiers, 9000, null)).toBe(platinum);
  });

  it('moves up from the current tier', () => {
    expect(tierFor(tiers, 2500, 't-s')).toBe(gold);
  });

  it('never moves down, even when lifetime points fall (refund reversals)', () => {
    expect(tierFor(tiers, 100, 't-p')).toBe(platinum);
    expect(tierFor(tiers, 2500, 't-p')).toBe(platinum);
  });

  it('falls back to the qualified tier when the current tier was removed', () => {
    expect(tierFor(tiers, 2500, 't-gone')).toBe(gold);
  });

  it('is null when nothing qualifies and there is no current tier', () => {
    expect(tierFor([gold], 100, null)).toBeNull();
    expect(tierFor([], 100, null)).toBeNull();
  });
});

describe('couponDiscount', () => {
  it('a percent coupon is capped by maxDiscount', () => {
    // 10% of ₹1,000 = ₹100, capped at ₹50
    expect(
      couponDiscount({ type: 'percent', value: 10, maxDiscount: 50 }, 1000),
    ).toEqual({ discountAmount: 50, freeDelivery: false });
    // 10% of ₹300 = ₹30, under the cap
    expect(
      couponDiscount({ type: 'percent', value: 10, maxDiscount: 50 }, 300)
        .discountAmount,
    ).toBe(30);
  });

  it('a percent coupon is exact to the paisa, half up', () => {
    // 12.5% of ₹99.99 = ₹12.49875 → ₹12.50
    expect(
      couponDiscount({ type: 'percent', value: 12.5, maxDiscount: null }, 99.99)
        .discountAmount,
    ).toBe(12.5);
  });

  it('a flat coupon is clamped to the subtotal', () => {
    expect(
      couponDiscount({ type: 'flat', value: 200, maxDiscount: null }, 150),
    ).toEqual({ discountAmount: 150, freeDelivery: false });
    expect(
      couponDiscount({ type: 'flat', value: 200, maxDiscount: null }, 500)
        .discountAmount,
    ).toBe(200);
  });

  it('free delivery takes nothing off the subtotal and flags the fee', () => {
    expect(
      couponDiscount(
        { type: 'free_delivery', value: 0, maxDiscount: null },
        500,
      ),
    ).toEqual({ discountAmount: 0, freeDelivery: true });
  });

  it('an unknown type discounts nothing', () => {
    expect(
      couponDiscount({ type: 'bogus', value: 50, maxDiscount: null }, 500)
        .discountAmount,
    ).toBe(0);
  });
});

describe('meetsCouponMinimum', () => {
  it('is exact to the paisa', () => {
    expect(meetsCouponMinimum({ minOrderValue: 500 }, 499.99)).toBe(false);
    expect(meetsCouponMinimum({ minOrderValue: 500 }, 500)).toBe(true);
    expect(meetsCouponMinimum({ minOrderValue: 0 }, 0)).toBe(true);
  });
});

describe('loyaltyRefundFraction (QA-8 P3-1)', () => {
  it('settles the delivery fee first', () => {
    expect(loyaltyRefundFraction(40, 640, 40)).toBe(0);
    expect(loyaltyRefundFraction(20, 640, 40)).toBe(0);
    expect(loyaltyRefundFraction(340, 640, 40)).toBe(0.5);
    expect(loyaltyRefundFraction(640, 640, 40)).toBe(1);
    expect(loyaltyRefundFraction(700, 640, 40)).toBe(1);
  });

  it('without a fee it is the plain share of the bill', () => {
    expect(loyaltyRefundFraction(40, 100, 0)).toBe(0.4);
    expect(loyaltyRefundFraction(40, 100, NaN)).toBe(0.4);
  });

  it('money paid only the fee (points paid the food): a refund is the fee, share 0', () => {
    expect(loyaltyRefundFraction(40, 40, 40)).toBe(0);
    expect(loyaltyRefundFraction(40, 40.01, 40)).toBe(0);
  });

  it('reads the fee and its GST from the pricing', () => {
    expect(deliveryFeeShare({ deliveryFee: 40, deliveryFeeTax: 7.2 })).toBe(
      47.2,
    );
    expect(deliveryFeeShare({ deliveryFee: 40 })).toBe(40);
    expect(deliveryFeeShare({})).toBe(0);
    expect(deliveryFeeShare({ deliveryFee: 0, deliveryFeeTax: 3 })).toBe(0);
  });
});
