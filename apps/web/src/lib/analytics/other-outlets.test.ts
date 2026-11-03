import { describe, expect, it } from 'vitest';
import type { OutletToday } from '@ocopus/client-core';
import { isQuietOutlet, otherOutletsView } from './other-outlets';

const outlet = (
  businessId: string,
  orders: number,
  netSales: number | null,
  extra: Partial<OutletToday> = {},
): OutletToday => ({
  businessId,
  name: businessId,
  slug: businessId,
  type: 'restaurant',
  role: 'business_owner',
  currency: 'INR',
  timeZone: 'Asia/Kolkata',
  date: '2026-11-03',
  isOpenNow: true,
  orders,
  money: netSales !== null,
  netSales,
  bills: netSales === null ? null : orders,
  ...extra,
});

describe('otherOutletsView', () => {
  it('leaves out the outlet on screen', () => {
    const v = otherOutletsView([outlet('here', 5, 500), outlet('b', 1, 100)], 'here');
    expect(v.ranked.map((o) => o.businessId)).toEqual(['b']);
    expect(v.more).toBe(false);
  });

  it('shows the top three by net sales and folds the quiet ones', () => {
    const v = otherOutletsView(
      [
        outlet('here', 9, 900),
        outlet('a', 1, 100),
        outlet('b', 2, 400),
        outlet('c', 9, 50),
        outlet('d', 3, 300),
        outlet('z1', 0, 0),
        outlet('z2', 0, null, { money: false }),
      ],
      'here',
    );
    expect(v.byMoney).toBe(true);
    expect(v.top.map((o) => o.businessId)).toEqual(['b', 'd', 'a']);
    expect(v.quiet.map((o) => o.businessId)).toEqual(['z1', 'z2']);
    expect(v.ranked.map((o) => o.businessId)).toEqual(['b', 'd', 'a', 'c', 'z1', 'z2']);
    expect(v.more).toBe(true);
  });

  it('ranks by orders when any busy outlet hides money', () => {
    const v = otherOutletsView(
      [outlet('a', 1, 999), outlet('b', 4, null, { money: false }), outlet('c', 2, 10)],
      'here',
    );
    expect(v.byMoney).toBe(false);
    expect(v.top.map((o) => o.businessId)).toEqual(['b', 'c', 'a']);
  });

  it('ranks by orders across currencies (never compares amounts)', () => {
    const v = otherOutletsView(
      [outlet('a', 1, 5000), outlet('b', 3, 10, { currency: 'AED' })],
      'here',
    );
    expect(v.byMoney).toBe(false);
    expect(v.top.map((o) => o.businessId)).toEqual(['b', 'a']);
  });

  it('has no rows when every other outlet is quiet', () => {
    const v = otherOutletsView(
      [outlet('here', 3, 30), outlet('a', 0, 0), outlet('b', 0, 0)],
      'here',
    );
    expect(v.top).toEqual([]);
    expect(v.quiet.map((o) => o.businessId)).toEqual(['a', 'b']);
    expect(v.more).toBe(true);
  });

  it('treats an outlet with orders but no sales yet as busy', () => {
    expect(isQuietOutlet(outlet('a', 2, 0))).toBe(false);
    expect(isQuietOutlet(outlet('a', 0, null))).toBe(true);
  });
});
