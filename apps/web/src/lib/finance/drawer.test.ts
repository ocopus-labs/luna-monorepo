import { describe, expect, it } from 'vitest';
import type { DrawerTotals } from '@ocopus/client-core';
import { drawerSteps } from './drawer';
import { channelLabel } from './format';

/** UI-4d: the cash drawer waterfall and the payments channel words. */

const totals = (o: Partial<DrawerTotals> = {}): DrawerTotals =>
  ({
    openingAmount: 2000,
    salesCount: 2,
    salesTotal: 1699,
    tipsCount: 0,
    tipsTotal: 0,
    receiptsCount: 0,
    receiptsTotal: 0,
    refundsCount: 0,
    refundsTotal: 0,
    payoutsCount: 0,
    payoutsTotal: 0,
    adjustmentsCount: 0,
    adjustmentsTotal: 0,
    cashInCount: 2,
    cashInTotal: 1699,
    cashOutCount: 0,
    cashOutTotal: 0,
    lateCashCount: 0,
    lateCashTotal: 0,
    expectedAmount: 3699,
    ...o,
  }) as DrawerTotals;

describe('drawerSteps', () => {
  it('opening float, the steps that moved cash, then the server’s expected amount', () => {
    const s = drawerSteps(
      totals({ refundsCount: 1, refundsTotal: 300, expectedAmount: 3399 }),
      'INR',
    );
    expect(s.map((x) => [x.id, x.value, !!x.total])).toEqual([
      ['opening', 2000, true],
      ['sales', 1699, false],
      ['refunds', -300, false],
      ['expected', 3399, true],
    ]);
    // Cash out is drawn as a decrease, whatever sign the server sent.
    expect(drawerSteps(totals({ payoutsCount: 1, payoutsTotal: -50 }), 'INR')).toContainEqual(
      expect.objectContaining({ id: 'payouts', value: -50 }),
    );
  });

  it('leaves zero steps out, so a float alone is just two totals', () => {
    const s = drawerSteps(totals({ salesCount: 0, salesTotal: 0, expectedAmount: 2000 }), 'INR');
    expect(s.map((x) => x.id)).toEqual(['opening', 'expected']);
  });

  it('never re-adds the steps: the expected amount is the server’s', () => {
    const s = drawerSteps(totals({ expectedAmount: 1234.5 }), 'INR');
    expect(s.at(-1)).toMatchObject({ id: 'expected', value: 1234.5 });
  });

  it('adds what was counted as its own bar, in the drawer’s currency', () => {
    const s = drawerSteps(totals(), 'AED', 3600);
    expect(s.at(-1)).toMatchObject({ id: 'counted', value: 3600, total: true });
    expect(s.at(-1)?.display).toContain('3,600');
    expect(s.at(-1)?.display).not.toContain('₹');
  });
});

describe('channelLabel', () => {
  it('names how the order came in, else its type, else Other', () => {
    expect(channelLabel('table_qr')).toBe('Table QR');
    expect(channelLabel('apps')).toBe('Delivery apps');
    expect(channelLabel('takeaway')).toBe('Takeaway');
    expect(channelLabel('other')).toBe('Other');
  });
});
