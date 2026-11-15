// Manual movements by role (BE-INV-06), Decimal stock (BE-INV-05), the
// derived status and unit-family lock (BE-INV-10), the cost shape for STAFF
// (D19) and the stats aggregate (BE-INV-21).
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { InventoryService } from './inventory.service';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';

const STAFF = { userId: 'u-s', name: 'Sam', role: 'staff' };
const MANAGER = { userId: 'u-m', name: 'Asha', role: 'manager' };
const ACCOUNTANT = { userId: 'u-a', name: 'Ana', role: 'accountant' };

function setup(stock = '20000', extra: Record<string, unknown> = {}) {
  const db = createFakeStockDb({
    items: [
      {
        id: 'flour',
        businessId: 'r-1',
        stockBase: stock,
        avgCostBase: '0.04',
        displayUnit: 'kg',
        baseUnit: 'g',
        parBase: '5000',
        ...extra,
      },
    ],
    restaurants: [{ id: 'r-1', enabledFeatures: ['inventory'] }],
  });
  const c = db.client;
  c.order = { findMany: jest.fn().mockResolvedValue([]) };
  c.stockTransaction.count = jest.fn(async () => db.ledger.length);
  // The movement history read after a write.
  c.stockTransaction.findMany = jest.fn(async ({ where }: any) =>
    db.ledger
      .filter(
        (r) =>
          (!where.inventoryItemId ||
            r.inventoryItemId === where.inventoryItemId) &&
          r.businessId === where.businessId,
      )
      .reverse()
      .map((r) => ({
        ...r,
        qtyBase: new Prisma.Decimal(r.qtyBase),
        stockAfterBase: new Prisma.Decimal(r.stockAfterBase),
        unitCostBase: new Prisma.Decimal(r.unitCostBase),
        value: new Prisma.Decimal(r.value),
        performedAt: new Date(),
      })),
  );
  // usageFor: no sales in these specs.
  const raw = c.$queryRaw;
  c.$queryRaw = jest.fn(async (first: any, ...rest: any[]) => {
    const strings: readonly string[] = Array.isArray(first)
      ? first
      : first.strings;
    if (strings.join('?').includes('-SUM("qty_base")')) return [];
    return raw(first, ...rest);
  });
  const recompute = jest.fn().mockResolvedValue([]);
  const service = new InventoryService(
    c,
    { create: jest.fn() } as never,
    { recompute } as never,
    { emit: jest.fn() } as never,
  );
  return { db, service, c, recompute };
}

describe('InventoryService.postMovement (BE-INV-06)', () => {
  it('STAFF adjust → 403 STOCK_ACTION_NOT_ALLOWED', async () => {
    const t = setup();
    await expect(
      t.service.postMovement(
        'r-1',
        'flour',
        { kind: 'adjust', qty: 12, reasonCode: 'count_correction' },
        STAFF,
      ),
    ).rejects.toMatchObject({ response: { code: 'STOCK_ACTION_NOT_ALLOWED' } });
    await expect(
      t.service.postMovement(
        'r-1',
        'flour',
        { kind: 'remove', qty: 1, reasonCode: 'damaged' },
        STAFF,
      ),
    ).rejects.toMatchObject({ response: { code: 'STOCK_ACTION_NOT_ALLOWED' } });
    expect(t.db.ledger).toHaveLength(0);
  });

  it('ACCOUNTANT posts nothing', async () => {
    const t = setup();
    await expect(
      t.service.postMovement(
        'r-1',
        'flour',
        { kind: 'add', qty: 1 },
        ACCOUNTANT,
      ),
    ).rejects.toMatchObject({
      response: { code: 'STOCK_ACTION_NOT_ALLOWED' },
    });
  });

  it('STAFF waste without a reason → 422 REASON_REQUIRED; `other` needs a note', async () => {
    const t = setup();
    await expect(
      t.service.postMovement('r-1', 'flour', { kind: 'waste', qty: 1 }, STAFF),
    ).rejects.toMatchObject({
      response: { code: 'REASON_REQUIRED' },
    });
    await expect(
      t.service.postMovement(
        'r-1',
        'flour',
        { kind: 'waste', qty: 1, reasonCode: 'other' },
        STAFF,
      ),
    ).rejects.toMatchObject({ response: { code: 'REASON_REQUIRED' } });
    await t.service.postMovement(
      'r-1',
      'flour',
      { kind: 'waste', qty: 0.5, reasonCode: 'spoiled' },
      STAFF,
    );
    expect(t.db.stockOf('flour')).toBe('19500.000');
    expect(t.db.ledger[0]).toMatchObject({
      kind: 'waste',
      reasonCode: 'spoiled',
      qtyBase: '-500.000',
      value: '-20.00',
    });
  });

  it('STAFF may add stock but not with a cost', async () => {
    const t = setup();
    await expect(
      t.service.postMovement(
        'r-1',
        'flour',
        { kind: 'add', qty: 1, unitCost: 45 },
        STAFF,
      ),
    ).rejects.toMatchObject({ response: { code: 'STOCK_ACTION_NOT_ALLOWED' } });
    const r = await t.service.postMovement(
      'r-1',
      'flour',
      { kind: 'add', qty: 1 },
      STAFF,
    );
    expect(t.db.stockOf('flour')).toBe('21000.000');
    // No cost or value in a STAFF response (D19).
    expect(r.item).not.toHaveProperty('avgCostBase');
    expect(r.item).not.toHaveProperty('value');
  });

  it('MGR adjust 12 kg on 20 kg → one −8 kg `adjust` movement', async () => {
    const t = setup();
    const r = await t.service.postMovement(
      'r-1',
      'flour',
      { kind: 'adjust', qty: 12, reasonCode: 'count_correction' },
      MANAGER,
    );
    expect(t.db.stockOf('flour')).toBe('12000.000');
    expect(t.db.ledger).toHaveLength(1);
    expect(t.db.ledger[0]).toMatchObject({
      kind: 'adjust',
      qtyBase: '-8000.000',
    });
    expect(r.item.avgCostBase).toBe('0.040000');
  });

  it('a manual waste below zero is refused (422 STOCK_WOULD_GO_NEGATIVE)', async () => {
    const t = setup('300');
    await expect(
      t.service.postMovement(
        'r-1',
        'flour',
        { kind: 'waste', qty: 0.5, reasonCode: 'spoiled' },
        STAFF,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'STOCK_WOULD_GO_NEGATIVE',
        details: { onHandBase: '300.000' },
      },
    });
    expect(t.db.stockOf('flour')).toBe('300.000');
  });

  it('three adds of 0.1 kg are exactly 300 g (BE-INV-05)', async () => {
    const t = setup('0');
    for (let i = 0; i < 3; i++)
      await t.service.postMovement(
        'r-1',
        'flour',
        { kind: 'add', qty: 0.1 },
        MANAGER,
      );
    expect(t.db.stockOf('flour')).toBe('300.000');
  });

  it('add with a cost updates the weighted average (§9.4)', async () => {
    const t = setup('4780', { avgCostBase: '0.372' });
    await t.service.postMovement(
      'r-1',
      'flour',
      { kind: 'add', qty: 10, unitCost: 380 },
      MANAGER,
    );
    expect(t.db.avgOf('flour')).toBe('0.377413');
  });

  it('an item that does not track stock takes no movement', async () => {
    const t = setup('0', { trackStock: false });
    await expect(
      t.service.postMovement('r-1', 'flour', { kind: 'add', qty: 1 }, MANAGER),
    ).rejects.toMatchObject({
      response: { code: 'STOCK_UNTRACKED' },
    });
  });

  it('a retry with the same idempotency key moves nothing twice', async () => {
    const t = setup('0');
    await t.service.postMovement(
      'r-1',
      'flour',
      { kind: 'add', qty: 1, idempotencyKey: 'k1' },
      MANAGER,
    );
    const again = await t.service.postMovement(
      'r-1',
      'flour',
      { kind: 'add', qty: 1, idempotencyKey: 'k1' },
      MANAGER,
    );
    expect(again.idempotentReplay).toBe(true);
    expect(t.db.stockOf('flour')).toBe('1000.000');
  });

  it('recomputes availability for the moved item', async () => {
    const t = setup();
    await t.service.postMovement(
      'r-1',
      'flour',
      { kind: 'add', qty: 1 },
      MANAGER,
    );
    expect(t.recompute).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      { inventoryItemIds: ['flour'] },
      5,
    );
  });
});

describe('InventoryService.toDto (BE-INV-10, D19)', () => {
  const row = (stockBase: string) => ({
    id: 'x',
    name: 'Paneer',
    sku: 'P',
    barcode: null,
    barcodeFormat: null,
    category: 'dairy',
    kind: 'raw',
    baseUnit: 'g',
    displayUnit: 'kg',
    units: [],
    stockBase: new Prisma.Decimal(stockBase),
    parBase: new Prisma.Decimal(1000),
    yieldPct: new Prisma.Decimal(100),
    tolerancePct: null,
    toleranceAbsBase: null,
    trackStock: true,
    gatesAvailability: true,
    restockOnReturn: false,
    trackExpiry: false,
    expiryDate: null,
    isActive: true,
    lastCountedAt: null,
    avgCostBase: new Prisma.Decimal('0.38'),
    lastCostBase: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const service = new InventoryService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  it('status is derived; negative is Count needed', () => {
    expect(
      service.toDto(row('-120') as never, { canSeeCost: true }).status,
    ).toBe('count_needed');
    expect(
      service.toDto(row('900') as never, { canSeeCost: true }).status,
    ).toBe('low_stock');
  });

  it('cost fields only for cost roles', () => {
    const mgr = service.toDto(row('4780') as never, { canSeeCost: true });
    expect(mgr.value).toBe('1816.40');
    const staff = service.toDto(row('4780') as never, { canSeeCost: false });
    expect(staff).not.toHaveProperty('avgCostBase');
    expect(staff).not.toHaveProperty('value');
  });

  const now = new Date('2026-11-15T12:00:00Z');
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

  it('days left over a full 14-day window', () => {
    const d = service.toDto(row('4780') as never, {
      canSeeCost: false,
      usage: { used: new Prisma.Decimal(14000), firstAt: daysAgo(13.5) },
      now,
    });
    expect(d.coverState).toBe('days');
    expect(d.dailyUsageBase).toBe('1000.000');
    expect(d.daysLeft).toBe('4.7');
  });

  it('CE-8: one sale today is "not enough history", never 1852.6 days', () => {
    const d = service.toDto(row('19850') as never, {
      canSeeCost: false,
      usage: { used: new Prisma.Decimal(150), firstAt: daysAgo(0.1) },
      now,
    });
    expect(d.coverState).toBe('short_history');
    expect(d.daysLeft).toBeNull();
    expect(d.dailyUsageBase).toBeNull();
  });

  it('CE-8: divides by the days observed, whole days above 10', () => {
    // 4.5 L over 3 days = 1.5 L a day: 19.85 L is 13 days (14-day divisor: 61.7).
    const d = service.toDto(row('19850') as never, {
      canSeeCost: false,
      usage: { used: new Prisma.Decimal(4500), firstAt: daysAgo(2.5) },
      now,
    });
    expect(d.coverState).toBe('days');
    expect(d.dailyUsageBase).toBe('1500.000');
    expect(d.daysLeft).toBe('13.0');
  });

  it('no usage: no cover figure', () => {
    const d = service.toDto(row('4780') as never, { canSeeCost: false });
    expect(d.coverState).toBe('none');
    expect(d.daysLeft).toBeNull();
  });
});

describe('InventoryService.update (BE-INV-10)', () => {
  it('refuses a base-family change once the item has stock (UNIT_FAMILY_LOCKED)', async () => {
    const t = setup('1000');
    t.c.$queryRaw = jest.fn().mockResolvedValue([]);
    t.c.recipeLine.count = jest.fn().mockResolvedValue(0);
    t.c.stockTransaction.count = jest.fn().mockResolvedValue(0);
    t.c.inventoryItem.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    await expect(
      t.service.update('r-1', 'flour', { displayUnit: 'l' }, MANAGER),
    ).rejects.toMatchObject({
      response: { code: 'UNIT_FAMILY_LOCKED' },
    });
    expect(t.c.inventoryItem.updateMany).not.toHaveBeenCalled();
  });

  it('a display-unit change in the family is free, and status is never client-set', async () => {
    const t = setup('1000');
    t.c.$queryRaw = jest.fn().mockResolvedValue([]);
    t.c.inventoryItem.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    await t.service
      .update(
        'r-1',
        'flour',
        { displayUnit: 'g', status: 'in_stock' } as never,
        MANAGER,
      )
      .catch(() => undefined);
    const data = t.c.inventoryItem.updateMany.mock.calls[0][0].data;
    expect(data.displayUnit).toBe('g');
    expect(data.status).toBe('low_stock');
    expect(data.currentStock).toBe('1000.000');
  });
});

describe('custom units', () => {
  it('a pack name can be a custom unit; a measuring unit cannot', () => {
    const units = (
      InventoryService as unknown as {
        customUnitsOf: (
          b: string,
          u: unknown[],
        ) => { name: string; factorBase: { toFixed: () => string } }[];
      }
    ).customUnitsOf;
    expect(
      units('g', [
        { name: 'Bag', qty: 25, unit: 'kg' },
      ])[0]!.factorBase.toFixed(),
    ).toBe('25000');
    expect(() => units('g', [{ name: 'kg', qty: 1, unit: 'kg' }])).toThrow();
    expect(() => units('g', [{ name: 'Cup', qty: 1, unit: 'ml' }])).toThrow();
  });
});
