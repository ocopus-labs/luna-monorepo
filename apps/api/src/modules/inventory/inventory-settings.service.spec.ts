// settings.inventory saves (inventory-brief §6.9, §9.2, D13): tolerance
// groups merge per group (a group sent replaces it, null resets it to the
// §9.2 default), the variance target and owner-notify threshold persist, and
// the audit diff names each changed group. Written under the business row
// lock, inside one transaction (asserted through `tx`).
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { resolveTolerance } from '@ocopus/domain';
import { InventorySettingsService } from './inventory-settings.service';

const makeMocks = (settings: Record<string, unknown>) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    business: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    business: { findUnique: jest.fn(), update: jest.fn() },
    auditLog: { create: jest.fn() },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const recompute = jest.fn().mockResolvedValue([]);
  const events = { emit: jest.fn() };
  const service = new InventorySettingsService(
    prisma as any,
    { recompute } as any,
    events as any,
  );
  const saved = () =>
    tx.business.update.mock.calls[0][0].data.settings as Record<string, any>;
  const changes = () =>
    tx.auditLog.create.mock.calls[0][0].data.details.changes as Record<
      string,
      { from: unknown; to: unknown }
    >;
  return { service, prisma, tx, recompute, saved, changes };
};

const STORED = {
  taxRate: '5',
  versions: { inventory: 3 },
  inventory: {
    lowPortionThreshold: 5,
    tolerances: {
      dairy: { pct: 2, absBase: 50 },
      meat: { pct: 3, absBase: 40 },
      vegetables: { pct: 4, absBase: 80 },
    },
  },
};

describe('InventorySettingsService.update: tolerances', () => {
  it('a group sent replaces it, null resets it, groups not sent stay; the diff names each group', async () => {
    const m = makeMocks(STORED);
    const out = await m.service.update(
      'r-1',
      {
        tolerances: {
          dairy: { pct: 4, absBase: 60 },
          meat: null,
          spices: { pct: 6, absBase: 10 },
        },
      } as any,
      'u-o',
    );

    expect(out.tolerances).toEqual({
      dairy: { pct: 4, absBase: 60 },
      spices: { pct: 6, absBase: 10 },
      vegetables: { pct: 4, absBase: 80 },
    });
    // Written through tx, under the row lock, other sections untouched.
    expect(m.tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "businesses" WHERE id = $1 FOR UPDATE',
      'r-1',
    );
    expect(m.prisma.business.update).not.toHaveBeenCalled();
    expect(m.saved().inventory.tolerances).toEqual(out.tolerances);
    expect(m.saved().taxRate).toBe('5');
    expect(out.version).toBe(4);

    expect(m.changes()).toEqual({
      'tolerances.dairy': {
        from: { pct: 2, absBase: 50 },
        to: { pct: 4, absBase: 60 },
      },
      'tolerances.meat': { from: { pct: 3, absBase: 40 }, to: null },
      'tolerances.spices': { from: null, to: { pct: 6, absBase: 10 } },
    });
    expect(m.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: 'r-1',
        userId: 'u-o',
        action: 'inventory.settings_updated',
      }),
    });
  });

  it('a reset group falls back to the §9.2 default when resolving an item band', async () => {
    const m = makeMocks(STORED);
    const out = await m.service.update(
      'r-1',
      { tolerances: { meat: null } } as any,
      'u-o',
    );
    expect(
      resolveTolerance({ category: 'meat', baseUnit: 'g', kind: 'raw' }, out),
    ).toMatchObject({ pct: '2', absBase: '50', source: 'default' });
    expect(
      resolveTolerance({ category: 'dairy', baseUnit: 'g', kind: 'raw' }, out),
    ).toMatchObject({ pct: '2', absBase: '50', source: 'business' });
  });

  it('saving other fields leaves tolerances alone and out of the diff', async () => {
    const m = makeMocks(STORED);
    const out = await m.service.update(
      'r-1',
      { varianceTargetPct: 5 } as any,
      'u-o',
    );
    expect(out.tolerances).toEqual(STORED.inventory.tolerances);
    expect(Object.keys(m.changes())).toEqual(['varianceTargetPct']);
  });

  it('resending the same band is no change', async () => {
    const m = makeMocks(STORED);
    await m.service.update(
      'r-1',
      { tolerances: { dairy: { pct: 2, absBase: 50 } } } as any,
      'u-o',
    );
    expect(m.changes()).toEqual({});
  });
});

describe('InventorySettingsService.update: variance target and owner notify', () => {
  it('varianceTargetPct and ownerNotifyValue are saved and audited from → to', async () => {
    const m = makeMocks(STORED);
    const out = await m.service.update(
      'r-1',
      { varianceTargetPct: 4.5, ownerNotifyValue: 5000 } as any,
      'u-o',
    );
    expect(out).toMatchObject({
      varianceTargetPct: 4.5,
      ownerNotifyValue: 5000,
    });
    expect(m.saved().inventory).toMatchObject({
      varianceTargetPct: 4.5,
      ownerNotifyValue: 5000,
    });
    expect(m.changes()).toEqual({
      varianceTargetPct: { from: 3, to: 4.5 },
      ownerNotifyValue: { from: 2000, to: 5000 },
    });
    // The low threshold did not move: no restate of every dish.
    expect(m.recompute).not.toHaveBeenCalled();
  });

  it('ownerNotifyValue 0 (never notify) is kept, not replaced by the default', async () => {
    const m = makeMocks(STORED);
    const out = await m.service.update(
      'r-1',
      { ownerNotifyValue: 0 } as any,
      'u-o',
    );
    expect(out.ownerNotifyValue).toBe(0);
    expect(m.saved().inventory.ownerNotifyValue).toBe(0);
  });

  it('a stale expectedVersion → 409 SETTINGS_CONFLICT and nothing is written', async () => {
    const m = makeMocks(STORED);
    await expect(
      m.service.update(
        'r-1',
        { ownerNotifyValue: 100, expectedVersion: 2 } as any,
        'u-o',
      ),
    ).rejects.toMatchObject({ response: { code: 'SETTINGS_CONFLICT' } });
    expect(m.tx.business.update).not.toHaveBeenCalled();
    expect(m.tx.auditLog.create).not.toHaveBeenCalled();
  });
});

describe('InventorySettingsService.update: owner-only purchasing controls (RX-04)', () => {
  const STORED_PO = {
    versions: { inventory: 1 },
    inventory: { poApprovalThreshold: 20000, receiptCostTolerancePct: 2 },
  };

  it('a manager can’t loosen the receipt-cost tolerance or the approval threshold', async () => {
    for (const change of [
      { receiptCostTolerancePct: 100 },
      { poApprovalThreshold: 0 },
      // RX-05: the bill match tolerances too.
      { billPriceTolerancePct: 50 },
      { billQtyTolerancePct: 10 },
    ]) {
      const m = makeMocks(STORED_PO);
      await expect(
        m.service.update('r-1', change as any, 'u-m', { role: 'manager' }),
      ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
      expect(m.tx.business.update).not.toHaveBeenCalled();
    }
  });

  it('a manager saving the form with them unchanged is fine; an owner changes them', async () => {
    const same = makeMocks(STORED_PO);
    await same.service.update(
      'r-1',
      {
        poApprovalThreshold: 20000,
        receiptCostTolerancePct: 2,
        lowPortionThreshold: 7,
      } as any,
      'u-m',
      { role: 'manager' },
    );
    expect(same.saved().inventory.lowPortionThreshold).toBe(7);
    const owner = makeMocks(STORED_PO);
    const out = await owner.service.update(
      'r-1',
      { receiptCostTolerancePct: 5 } as any,
      'u-o',
      { role: 'restaurant_owner' },
    );
    expect(out.receiptCostTolerancePct).toBe(5);
    const bills = await makeMocks(STORED_PO).service.update(
      'r-1',
      { billPriceTolerancePct: 3, billQtyTolerancePct: 1 } as any,
      'u-o',
      { role: 'restaurant_owner' },
    );
    expect(bills).toMatchObject({ billPriceTolerancePct: 3, billQtyTolerancePct: 1 });
  });
});
