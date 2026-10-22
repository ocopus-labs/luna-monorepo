import { describe, expect, it } from 'vitest';
import type { LoyaltyBalance } from '@ocopus/client-core';
import { pointsLine, rewardRowDetail } from './rewards';

/** CX13: the points line never promises money the till won't give. */
const base: LoyaltyBalance = {
  businessId: 'b1',
  name: 'Apla Adda',
  slug: 'apla-adda',
  logo: null,
  currency: 'INR',
  active: true,
  showOnGuestPages: true,
  points: 1234,
  pointsValue: 123.4,
  lifetimePoints: 1500,
  tier: { name: 'Silver', minPoints: 0, multiplier: 1 },
  nextTier: null,
  progress: null,
  expiring: null,
  earn: { pointsPerUnit: 1, multiplier: 1 },
  redeem: {
    enabled: true,
    rate: 0.1,
    minimumPoints: 100,
    maxPctOfBill: 50,
    oncePerDay: false,
    canRedeemNow: true,
    pointsToMinimum: 0,
  },
  recent: [],
};

describe('pointsLine', () => {
  it('balance and its worth', () => {
    expect(pointsLine(base)).toBe('You have 1,234 pts · worth ₹123.40');
  });
  it('below the minimum: how many more', () => {
    expect(
      pointsLine({
        ...base,
        points: 60,
        pointsValue: 6,
        redeem: { ...base.redeem, canRedeemNow: false, pointsToMinimum: 40 },
      }),
    ).toBe('You have 60 pts · 40 pts more to use them');
  });
  it('paying with points off: the balance alone, no money', () => {
    const line = pointsLine({
      ...base,
      redeem: { ...base.redeem, enabled: false, canRedeemNow: false },
    });
    expect(line).toBe('You have 1,234 pts');
  });
  it('nothing when hidden, empty or missing', () => {
    expect(pointsLine({ ...base, showOnGuestPages: false })).toBeNull();
    expect(pointsLine({ ...base, points: 0 })).toBeNull();
    expect(pointsLine(null)).toBeNull();
  });
});

describe('rewardRowDetail', () => {
  it('tier and worth, or paused', () => {
    expect(rewardRowDetail(base)).toBe('Silver member · Worth ₹123.40');
    expect(rewardRowDetail({ ...base, active: false })).toBe('Paused by Apla Adda');
  });
});
