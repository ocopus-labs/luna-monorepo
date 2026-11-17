// RX-47 replenishment on the inventory money path: suggestions from min/max
// and velocity, warehouse vs supplier sources, tenant scoping of every read,
// drafts that only ever create drafts (keyed for retries), and the HQ read.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));
jest.mock('src/lib/billing', () => ({
  ...jest.requireActual<object>('src/lib/billing'),
  loadGuestFeatureState: jest.fn(),
  businessFeatureGranted: jest.fn(),
  outletCoverage: jest.fn(),
}));
jest.mock('src/lib/franchise', () => ({
  ...jest.requireActual<object>('src/lib/franchise'),
  hqScope: jest.fn(),
}));

import { HttpException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  businessFeatureGranted,
  loadGuestFeatureState,
  outletCoverage,
} from 'src/lib/billing';
import { hqScope } from 'src/lib/franchise';
import { TenantContext } from 'src/lib/tenant';
import { ReplenishmentService } from './replenishment.service';

const d = (v: string | number) => new Prisma.Decimal(v);
const NOW = new Date('2026-10-26T06:30:00.000Z'); // 12:00 IST

type Item = {
  id: string;
  name: string;
  sku: string;
  isActive: boolean;
  trackStock: boolean;
  stockBase: Prisma.Decimal;
  displayUnit: string;
  baseUnit: string;
  units: Array<{ name: string; factorBase: Prisma.Decimal }>;
};

const item = (id: string, stock: number, sku = id.toUpperCase()): Item => ({
  id,
  name: `Item ${id}`,
  sku,
  isActive: true,
  trackStock: true,
  stockBase: d(stock),
  displayUnit: 'pc',
  baseUnit: 'pc',
  units: [],
});

const rule = (
  inventoryItem: Item,
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: `rule-${inventoryItem.id}`,
  businessId: 'store-1',
  inventoryItemId: inventoryItem.id,
  reorderPoint: d(5),
  reorderQuantity: d(10),
  maxLevel: null,
  enabled: true,
  supplierId: null,
  mode: 'fixed',
  source: 'supplier',
  sourceBusinessId: null,
  velocityDays: null,
  leadTimeDays: null,
  coverDays: null,
  inventoryItem,
  supplier: null,
  ...over,
});

const SUPPLIER = { id: 'sup-1', name: 'Mill Co', status: 'active' };

function setup(
  opts: {
    rules?: Array<Record<string, unknown>>;
    demand?: Array<{ id: string; d: string[] }>;
    poLines?: Array<Record<string, unknown>>;
    committed?: Array<Record<string, unknown>>;
    inbound?: Array<Record<string, unknown>>;
    ourRecipes?: Array<Record<string, unknown>>;
    whRecipes?: Array<Record<string, unknown>>;
    whItems?: Array<Record<string, unknown>>;
    partners?: Array<{ id: string; name: string; kind: string }>;
    transfersOn?: boolean;
    automationOn?: boolean;
  } = {},
) {
  const rules = opts.rules ?? [];
  const recipeFindMany = jest.fn((args: { where: { businessId: string } }) =>
    Promise.resolve(
      args.where.businessId === 'store-1'
        ? (opts.ourRecipes ?? [])
        : (opts.whRecipes ?? []),
    ),
  );
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'store-1',
        timezone: 'Asia/Kolkata',
      }),
    },
    autoReorderRule: {
      findMany: jest.fn().mockResolvedValue(rules),
      upsert: jest.fn().mockResolvedValue({ id: 'r' }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $queryRaw: jest.fn().mockResolvedValue(opts.demand ?? []),
    purchaseOrderItem: {
      findMany: jest.fn().mockResolvedValue(opts.poLines ?? []),
    },
    stockTransferLine: {
      groupBy: jest.fn().mockResolvedValue(opts.committed ?? []),
      // Inbound lines, flattened with their transfer's status.
      findMany: jest.fn().mockResolvedValue(
        (opts.inbound ?? []).flatMap((t) =>
          (t.lines as Array<Record<string, unknown>>).map((l) => ({
            ...l,
            transfer: { status: t.status },
          })),
        ),
      ),
    },
    recipe: { findMany: recipeFindMany },
    inventoryItem: {
      findMany: jest.fn((args: { where: { businessId: string } }) =>
        Promise.resolve(
          args.where.businessId === 'store-1'
            ? rules.map((r) => ({
                id: (r.inventoryItem as Item).id,
                trackStock: true,
                isActive: true,
              }))
            : (opts.whItems ?? []),
        ),
      ),
    },
    supplier: { findFirst: jest.fn().mockResolvedValue({ id: 'sup-1' }) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const transfers = {
    partnersOf: jest.fn().mockResolvedValue({
      partners: opts.partners ?? [
        { id: 'wh-1', name: 'Central WH', kind: 'warehouse' },
      ],
      blocked: [],
    }),
    create: jest.fn().mockResolvedValue({
      transfer: { id: 'tr-1', lineCount: 1 },
    }),
  };
  const purchaseOrders = {
    create: jest.fn().mockResolvedValue({
      purchaseOrder: { id: 'po-9', orderNumber: 'PO-0009' },
    }),
  };
  jest.mocked(loadGuestFeatureState).mockResolvedValue({} as never);
  jest
    .mocked(businessFeatureGranted)
    .mockImplementation((_s, slug) =>
      slug === 'stock-transfers'
        ? (opts.transfersOn ?? true)
        : (opts.automationOn ?? true),
    );
  jest
    .mocked(outletCoverage)
    .mockImplementation((_p, ids) =>
      Promise.resolve(
        new Map(
          [...ids].map((id) => [id, { state: 'covered', graceUntil: null }]),
        ) as never,
      ),
    );
  const service = new ReplenishmentService(
    prisma as never,
    transfers as never,
    purchaseOrders as never,
  );
  return { service, prisma, transfers, purchaseOrders };
}

/** The `where` of a mock's first call (the reads are asserted for tenant scope). */
const whereOf = (fn: jest.Mock): Record<string, unknown> =>
  (fn.mock.calls[0] as [{ where: Record<string, unknown> }])[0].where;

const ACTOR = { userId: 'u-1', name: 'Asha', role: 'MANAGER' };

describe('ReplenishmentService.suggestions', () => {
  it('fixed rule at or below the point → up to max from the supplier', async () => {
    const t = setup({
      rules: [
        rule(item('shirt', 3), {
          maxLevel: d(20),
          supplier: SUPPLIER,
          supplierId: 'sup-1',
        }),
      ],
    });
    const s = await t.service.suggestions('store-1', { now: NOW });
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0]).toMatchObject({
      inventoryItemId: 'shirt',
      onHand: '3.000',
      position: '3.000',
      min: '5.000',
      max: '20.000',
      suggestedQty: '17.000',
      source: 'supplier',
      supplier: { id: 'sup-1', name: 'Mill Co' },
      problem: null,
    });
    // Every read is this outlet's.
    expect(whereOf(t.prisma.autoReorderRule.findMany)).toMatchObject({
      businessId: 'store-1',
      enabled: true,
    });
    expect(whereOf(t.prisma.purchaseOrderItem.findMany)).toMatchObject({
      businessId: 'store-1',
      purchaseOrder: { businessId: 'store-1' },
    });
    expect(whereOf(t.prisma.stockTransferLine.groupBy)).toMatchObject({
      businessId: 'store-1',
      transfer: { businessId: 'store-1' },
    });
    expect(whereOf(t.prisma.stockTransferLine.findMany)).toMatchObject({
      transfer: { toBusinessId: 'store-1' },
    });
  });

  it('open POs and inbound transfers lift the position; promised stock lowers it', async () => {
    const t = setup({
      rules: [rule(item('shirt', 3), { maxLevel: d(20) })],
      poLines: [
        { inventoryItemId: 'shirt', qtyBase: d(6), receivedBase: d(2) },
      ],
      inbound: [
        {
          status: 'in_transit',
          lines: [
            {
              id: 'l1',
              sku: 'SHIRT',
              name: 'Shirt',
              catalogItemId: null,
              variantId: null,
              toItemId: null,
              qtyRequestedBase: d(5),
              qtySentBase: d(5),
              qtyReceivedBase: d(0),
              qtyDamagedBase: d(0),
            },
          ],
        },
      ],
      committed: [{ fromItemId: 'shirt', _sum: { qtyRequestedBase: d(1) } }],
    });
    const s = await t.service.suggestions('store-1', { now: NOW, all: true });
    // 3 + 4 on order + 5 inbound − 1 promised = 11 > 5: nothing needed.
    expect(s.lines[0]).toMatchObject({
      onOrder: '4.000',
      inbound: '5.000',
      committed: '1.000',
      position: '11.000',
      suggestedQty: '0.000',
    });
    const needing = await t.service.suggestions('store-1', { now: NOW });
    expect(needing.lines).toHaveLength(0);
  });

  it('velocity rule: levels from demand over complete local days', async () => {
    const t = setup({
      rules: [
        rule(item('tee', 4), {
          mode: 'velocity',
          reorderPoint: d(2),
          reorderQuantity: d(0),
          velocityDays: 14,
          leadTimeDays: 5,
          coverDays: 10,
        }),
      ],
      // windows 7/14/28/56/90 → 14 days sold 28 pc → 2/day.
      demand: [{ id: 'tee', d: ['10', '28', '40', '60', '80'] }],
    });
    const s = await t.service.suggestions('store-1', { now: NOW });
    expect(s.lines[0]).toMatchObject({
      dailyDemand: '2.000',
      velocityDays: 14,
      min: '12.000',
      max: '32.000',
      suggestedQty: '28.000',
    });
    // The window ends at today's midnight in the outlet's zone (IST).
    const sqlArgs = t.prisma.$queryRaw.mock.calls[0] as unknown[];
    expect(sqlArgs).toContainEqual(new Date('2026-10-25T18:30:00.000Z'));
    expect(sqlArgs).toContain('store-1');
    expect(s.demandThrough).toBe('2026-10-25');
  });

  it('warehouse source: the warehouse’s on hand of the linked variant, cross-tenant only for that warehouse', async () => {
    const shirt = item('shirt-m', 1);
    const t = setup({
      rules: [
        rule(shirt, {
          source: 'warehouse',
          sourceBusinessId: 'wh-1',
          maxLevel: d(6),
        }),
      ],
      ourRecipes: [
        {
          ownerType: 'catalog_option',
          menuItemId: 'cat-shirt',
          optionId: 'var-m',
          lines: [{ inventoryItemId: 'shirt-m' }],
        },
      ],
      whRecipes: [
        {
          ownerType: 'catalog_option',
          menuItemId: 'cat-shirt',
          optionId: 'var-m',
          lines: [{ inventoryItemId: 'wh-shirt-m' }],
        },
      ],
      whItems: [
        {
          id: 'wh-shirt-m',
          sku: 'WH-SKU',
          baseUnit: 'pc',
          isActive: true,
          trackStock: true,
          stockBase: d(40),
        },
      ],
    });
    const seen: Array<boolean> = [];
    t.prisma.inventoryItem.findMany.mockImplementation(
      (args: { where: { businessId: string } }) => {
        seen.push(TenantContext.isCrossTenant());
        expect(args.where.businessId).toBe('wh-1');
        return Promise.resolve([
          {
            id: 'wh-shirt-m',
            sku: 'WH-SKU',
            baseUnit: 'pc',
            isActive: true,
            trackStock: true,
            stockBase: d(40),
          },
        ]);
      },
    );
    const s = await t.service.suggestions('store-1', { now: NOW });
    expect(s.lines[0]).toMatchObject({
      source: 'warehouse',
      warehouse: { id: 'wh-1', name: 'Central WH', onHand: '40.000' },
      suggestedQty: '10.000',
      problem: null,
    });
    expect(seen).toEqual([true]);
  });

  it('a warehouse that is no longer a partner (or transfers off) is flagged, never read', async () => {
    const t = setup({
      rules: [
        rule(item('shirt', 0), {
          source: 'warehouse',
          sourceBusinessId: 'wh-x',
        }),
      ],
      partners: [{ id: 'wh-1', name: 'Central WH', kind: 'warehouse' }],
    });
    const s = await t.service.suggestions('store-1', { now: NOW });
    expect(s.lines[0].problem).toBe('warehouse_unavailable');
    expect(t.prisma.inventoryItem.findMany).not.toHaveBeenCalled();

    const off = setup({
      rules: [
        rule(item('shirt', 0), {
          source: 'warehouse',
          sourceBusinessId: 'wh-1',
        }),
      ],
      transfersOn: false,
    });
    const s2 = await off.service.suggestions('store-1', { now: NOW });
    expect(s2.transfersEnabled).toBe(false);
    expect(s2.lines[0].problem).toBe('warehouse_unavailable');
    expect(off.transfers.partnersOf).not.toHaveBeenCalled();
  });

  it('a supplier rule without an active supplier is flagged no_supplier', async () => {
    const t = setup({
      rules: [
        rule(item('shirt', 0), {
          supplier: { ...SUPPLIER, status: 'inactive' },
        }),
      ],
    });
    const s = await t.service.suggestions('store-1', { now: NOW });
    expect(s.lines[0]).toMatchObject({
      supplier: null,
      problem: 'no_supplier',
    });
  });
});

describe('ReplenishmentService.upsertRules', () => {
  const base = {
    inventoryItemIds: ['shirt'],
    mode: 'fixed' as const,
    reorderPoint: 5,
    reorderQuantity: 10,
    source: 'supplier' as const,
  };

  it('refuses a max below the reorder point', async () => {
    const t = setup({ rules: [rule(item('shirt', 0))] });
    await expect(
      t.service.upsertRules('store-1', { ...base, maxLevel: 2 }, ACTOR),
    ).rejects.toMatchObject({
      response: {
        code: 'REPLENISH_RULE_INVALID',
        details: { field: 'maxLevel' },
      },
    });
  });

  it('refuses a fixed rule with nothing to order', async () => {
    const t = setup({ rules: [rule(item('shirt', 0))] });
    await expect(
      t.service.upsertRules('store-1', { ...base, reorderQuantity: 0 }, ACTOR),
    ).rejects.toMatchObject({ response: { code: 'REPLENISH_RULE_INVALID' } });
  });

  it('refuses a warehouse the server doesn’t list for this outlet', async () => {
    const t = setup({ rules: [rule(item('shirt', 0))] });
    await expect(
      t.service.upsertRules(
        'store-1',
        { ...base, source: 'warehouse', sourceBusinessId: 'wh-other' },
        ACTOR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'REPLENISH_WAREHOUSE_UNAVAILABLE' },
    });
    expect(t.prisma.autoReorderRule.upsert).not.toHaveBeenCalled();
  });

  it('refuses an item of another outlet (not found here)', async () => {
    const t = setup({ rules: [] });
    await expect(
      t.service.upsertRules(
        'store-1',
        { ...base, inventoryItemIds: ['foreign'] },
        ACTOR,
      ),
    ).rejects.toThrow(/not found/i);
  });

  it('writes one row per item, scoped, with velocity defaults and a supplier dropped for a warehouse', async () => {
    const t = setup({
      rules: [rule(item('a', 0)), rule(item('b', 0))],
    });
    await t.service.upsertRules(
      'store-1',
      {
        inventoryItemIds: ['a', 'b', 'a'],
        mode: 'velocity',
        reorderPoint: 2,
        reorderQuantity: 0,
        maxLevel: 50,
        source: 'warehouse',
        sourceBusinessId: 'wh-1',
        supplierId: 'sup-1',
      },
      ACTOR,
    );
    expect(t.prisma.autoReorderRule.upsert).toHaveBeenCalledTimes(2);
    const call = (
      t.prisma.autoReorderRule.upsert.mock.calls[0] as [
        { where: unknown; create: unknown },
      ]
    )[0];
    expect(call.where).toEqual({
      businessId_inventoryItemId: {
        businessId: 'store-1',
        inventoryItemId: 'a',
      },
    });
    expect(call.create).toMatchObject({
      businessId: 'store-1',
      mode: 'velocity',
      maxLevel: null,
      source: 'warehouse',
      sourceBusinessId: 'wh-1',
      supplierId: null,
      velocityDays: 28,
      leadTimeDays: 7,
      coverDays: 14,
    });
    expect(whereOf(t.prisma.inventoryItem.findMany)).toMatchObject({
      businessId: 'store-1',
    });
    expect(t.prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });
});

describe('ReplenishmentService.createDrafts', () => {
  const linked = () => ({
    ourRecipes: [
      {
        ownerType: 'catalog_option',
        menuItemId: 'cat-shirt',
        optionId: 'var-m',
        lines: [{ inventoryItemId: 'shirt-m' }],
      },
    ],
    whRecipes: [
      {
        ownerType: 'catalog_option',
        menuItemId: 'cat-shirt',
        optionId: 'var-m',
        lines: [{ inventoryItemId: 'wh-shirt-m' }],
      },
    ],
    whItems: [
      {
        id: 'wh-shirt-m',
        sku: 'X',
        baseUnit: 'pc',
        isActive: true,
        trackStock: true,
        stockBase: d(40),
      },
    ],
  });

  it('a transfer request per warehouse (destination asks) and a draft PO per supplier, keyed from the call', async () => {
    const t = setup({
      ...linked(),
      rules: [
        rule(item('shirt-m', 0), {
          source: 'warehouse',
          sourceBusinessId: 'wh-1',
        }),
        rule(item('belt', 0), { supplier: SUPPLIER, supplierId: 'sup-1' }),
        rule(item('cap', 0)),
      ],
    });
    const out = await t.service.createDrafts(
      'store-1',
      {
        idempotencyKey: 'key-12345678',
        lines: [
          { inventoryItemId: 'shirt-m', qty: 6 },
          { inventoryItemId: 'belt', qty: 3 },
          { inventoryItemId: 'cap', qty: 2 },
        ],
      },
      ACTOR,
    );
    expect(t.transfers.create).toHaveBeenCalledWith(
      'store-1',
      {
        fromBusinessId: 'wh-1',
        toBusinessId: 'store-1',
        lines: [{ catalogItemId: 'cat-shirt', variantId: 'var-m', qty: 6 }],
        note: 'Replenishment request',
        idempotencyKey: 'key-12345678:rt:bac4570416d1c2e5',
      },
      ACTOR,
    );
    expect(t.purchaseOrders.create).toHaveBeenCalledTimes(2);
    type PoBody = { items: Array<Record<string, unknown>> };
    const [first, second] = (
      t.purchaseOrders.create.mock.calls as Array<[string, PoBody]>
    ).map((c) => c[1]);
    expect(first).toMatchObject({
      supplierId: 'sup-1',
      status: 'draft',
      items: [{ inventoryItemId: 'belt', quantity: 3, unit: 'pc' }],
      idempotencyKey: 'key-12345678:rp:3fc5ec9ce919df35',
    });
    // No prices from the client: the PO prices at cost.
    expect(first.items[0]).not.toHaveProperty('unitPrice');
    expect(second).toMatchObject({
      status: 'draft',
      idempotencyKey: 'key-12345678:rp:none',
    });
    expect(second).not.toHaveProperty('supplierId');
    expect(out.transfers).toEqual([
      {
        id: 'tr-1',
        from: { id: 'wh-1', name: 'Central WH' },
        lineCount: 1,
        replay: false,
      },
    ]);
    expect(out.purchaseOrders).toHaveLength(2);
    expect(out.failed).toEqual([]);
  });

  it('the same body again derives the same keys (replays, no second draft)', async () => {
    const t = setup({
      rules: [rule(item('belt', 0), { supplier: SUPPLIER })],
    });
    const body = {
      idempotencyKey: 'key-abcdefgh',
      lines: [{ inventoryItemId: 'belt', qty: 3 }],
    };
    await t.service.createDrafts('store-1', body, ACTOR);
    t.purchaseOrders.create.mockResolvedValueOnce({
      purchaseOrder: { id: 'po-9', orderNumber: 'PO-0009' },
      idempotentReplay: true,
    });
    const again = await t.service.createDrafts('store-1', body, ACTOR);
    const calls = t.purchaseOrders.create.mock.calls as Array<
      [string, unknown]
    >;
    expect(calls[0][1]).toEqual(calls[1][1]);
    expect(again.purchaseOrders[0].replay).toBe(true);
  });

  it('a group the owning service refuses is reported; the others still go', async () => {
    const t = setup({
      ...linked(),
      rules: [
        rule(item('shirt-m', 0), {
          source: 'warehouse',
          sourceBusinessId: 'wh-1',
        }),
        rule(item('belt', 0), { supplier: SUPPLIER }),
      ],
    });
    t.transfers.create.mockRejectedValueOnce(
      new HttpException(
        { code: 'TRANSFER_NEEDS_INVOICE', message: 'Different GSTIN.' },
        409,
      ),
    );
    const out = await t.service.createDrafts(
      'store-1',
      {
        idempotencyKey: 'key-zzzzzzzz',
        lines: [
          { inventoryItemId: 'shirt-m', qty: 1 },
          { inventoryItemId: 'belt', qty: 1 },
        ],
      },
      ACTOR,
    );
    expect(out.failed).toEqual([
      {
        source: 'warehouse',
        sourceId: 'wh-1',
        code: 'TRANSFER_NEEDS_INVOICE',
        message: 'Different GSTIN.',
        lineCount: 1,
      },
    ]);
    expect(out.purchaseOrders).toHaveLength(1);
  });

  it('a server error is not swallowed', async () => {
    const t = setup({ rules: [rule(item('belt', 0))] });
    t.purchaseOrders.create.mockRejectedValueOnce(new Error('db down'));
    await expect(
      t.service.createDrafts(
        'store-1',
        {
          idempotencyKey: 'key-11111111',
          lines: [{ inventoryItemId: 'belt', qty: 1 }],
        },
        ACTOR,
      ),
    ).rejects.toThrow('db down');
  });

  it('an item the warehouse doesn’t stock is skipped, not requested', async () => {
    const t = setup({
      rules: [
        rule(item('shirt-m', 0), {
          source: 'warehouse',
          sourceBusinessId: 'wh-1',
        }),
      ],
      whItems: [],
    });
    const out = await t.service.createDrafts(
      'store-1',
      {
        idempotencyKey: 'key-22222222',
        lines: [{ inventoryItemId: 'shirt-m', qty: 1 }],
      },
      ACTOR,
    );
    expect(out.skipped).toEqual([
      { inventoryItemId: 'shirt-m', reason: 'warehouse_not_stocked' },
    ]);
    expect(t.transfers.create).not.toHaveBeenCalled();
  });

  it('refuses duplicates and items without a rule', async () => {
    const t = setup({ rules: [rule(item('belt', 0))] });
    await expect(
      t.service.createDrafts(
        'store-1',
        {
          idempotencyKey: 'key-33333333',
          lines: [
            { inventoryItemId: 'belt', qty: 1 },
            { inventoryItemId: 'belt', qty: 2 },
          ],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'REPLENISH_LINE_INVALID',
        details: { index: 1, reason: 'duplicate' },
      },
    });
    await expect(
      t.service.createDrafts(
        'store-1',
        {
          idempotencyKey: 'key-44444444',
          lines: [{ inventoryItemId: 'ghost', qty: 1 }],
        },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(whereOf(t.prisma.autoReorderRule.findMany)).toMatchObject({
      businessId: 'store-1',
      inventoryItem: { businessId: 'store-1' },
    });
  });
});

describe('ReplenishmentService.createDrafts (units)', () => {
  const kgItem = (): Item => ({
    ...item('rice', 0),
    displayUnit: 'kg',
    baseUnit: 'g',
  });

  it('kg on the screen → grams on the transfer, kg on the PO', async () => {
    const t = setup({
      rules: [
        rule(kgItem(), { source: 'warehouse', sourceBusinessId: 'wh-1' }),
      ],
      whItems: [
        {
          id: 'wh-rice',
          sku: 'RICE',
          baseUnit: 'g',
          isActive: true,
          trackStock: true,
          stockBase: d(90000),
        },
      ],
    });
    await t.service.createDrafts(
      'store-1',
      {
        idempotencyKey: 'key-55555555',
        lines: [{ inventoryItemId: 'rice', qty: 2.5 }],
      },
      ACTOR,
    );
    const body = (
      t.transfers.create.mock.calls[0] as [
        string,
        { lines: Array<Record<string, unknown>> },
      ]
    )[1];
    expect(body.lines).toEqual([{ inventoryItemId: 'wh-rice', qty: 2500 }]);

    const po = setup({ rules: [rule(kgItem(), { supplier: SUPPLIER })] });
    await po.service.createDrafts(
      'store-1',
      {
        idempotencyKey: 'key-66666666',
        lines: [{ inventoryItemId: 'rice', qty: 2.5 }],
      },
      ACTOR,
    );
    const poBody = (
      po.purchaseOrders.create.mock.calls[0] as [
        string,
        { items: Array<Record<string, unknown>> },
      ]
    )[1];
    expect(poBody.items).toEqual([
      { inventoryItemId: 'rice', quantity: 2.5, unit: 'kg' },
    ]);
  });

  it('refuses a fraction of a piece', async () => {
    const dozen: Item = {
      ...item('egg', 0),
      displayUnit: 'dozen',
      units: [],
    };
    const t = setup({ rules: [rule(dozen)] });
    await expect(
      t.service.createDrafts(
        'store-1',
        {
          idempotencyKey: 'key-77777777',
          lines: [{ inventoryItemId: 'egg', qty: 0.333 }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'REPLENISH_LINE_INVALID',
        details: { index: 0, reason: 'qty' },
      },
    });
    expect(t.purchaseOrders.create).not.toHaveBeenCalled();
  });

  it('a paused rule drafts nothing', async () => {
    const t = setup({ rules: [rule(item('belt', 0), { enabled: false })] });
    await expect(
      t.service.createDrafts(
        'store-1',
        {
          idempotencyKey: 'key-88888888',
          lines: [{ inventoryItemId: 'belt', qty: 1 }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ response: { code: 'REPLENISH_RULE_MISSING' } });
  });
});

describe('ReplenishmentService.hqSuggestions', () => {
  it('reads covered outlets only, each in its own tenant scope; others listed, not read', async () => {
    const t = setup({ rules: [rule(item('shirt', 0))] });
    jest.mocked(hqScope).mockResolvedValue({
      reportable: [
        {
          businessId: 'store-1',
          name: 'Andheri',
          kind: 'store',
          coverage: 'covered',
          timeZone: 'Asia/Kolkata',
        },
        {
          businessId: 'store-2',
          name: 'Pune',
          kind: 'store',
          coverage: 'grace',
          timeZone: 'Asia/Kolkata',
        },
      ],
      outlets: [
        { businessId: 'store-1', name: 'Andheri', coverage: 'covered' },
        { businessId: 'store-2', name: 'Pune', coverage: 'grace' },
        { businessId: 'store-3', name: 'Nashik', coverage: 'uncovered' },
      ],
    } as never);
    const scopes: Array<string | undefined> = [];
    t.prisma.autoReorderRule.findMany.mockImplementation((() => {
      scopes.push(TenantContext.getBusinessId());
      return Promise.resolve([rule(item('shirt', 0))]);
    }) as never);
    const out = await t.service.hqSuggestions('fr-1', 'u-1', {}, NOW);
    expect(out.outlets.map((o) => o.businessId)).toEqual(['store-1']);
    expect(out.outlets[0]).toMatchObject({
      state: 'ok',
      needCount: 1,
      fromSupplier: 1,
    });
    expect(out.notCovered.map((o) => o.businessId)).toEqual([
      'store-2',
      'store-3',
    ]);
    expect(scopes).toEqual(['store-1']);
    expect(jest.mocked(hqScope)).toHaveBeenCalledWith(
      t.prisma,
      'fr-1',
      'u-1',
      expect.objectContaining({ activeOnly: true }),
    );
  });

  it('HQ never reads a partner warehouse outside the caller’s scope, and clips demand at the join', async () => {
    const t = setup({
      rules: [
        rule(item('shirt', 0), {
          source: 'warehouse',
          sourceBusinessId: 'wh-1',
        }),
      ],
      partners: [{ id: 'wh-1', name: 'Central WH', kind: 'warehouse' }],
    });
    jest.mocked(hqScope).mockResolvedValue({
      // An area manager of store-1 only: wh-1 is a partner, not in scope.
      reportable: [
        {
          businessId: 'store-1',
          name: 'Andheri',
          kind: 'store',
          coverage: 'covered',
          timeZone: 'Asia/Kolkata',
          joinedAt: new Date('2026-10-20T00:00:00.000Z'),
          visibleFrom: new Date('2026-10-20T00:00:00.000Z'),
        },
      ],
      outlets: [
        { businessId: 'store-1', name: 'Andheri', coverage: 'covered' },
      ],
    } as never);
    const out = await t.service.hqSuggestions('fr-1', 'u-1', {}, NOW);
    const line = out.outlets[0].lines[0];
    expect(line.problem).toBe('warehouse_unavailable');
    expect(line.warehouse).toMatchObject({ name: '', onHand: null });
    expect(t.prisma.inventoryItem.findMany).not.toHaveBeenCalled();
    // Joined 20 Oct (UTC) = 05:30 IST; the first complete day is 21 Oct,
    // so every window starts there, never before the join.
    const sqlArgs = t.prisma.$queryRaw.mock.calls[0] as unknown[];
    expect(sqlArgs).toContainEqual(new Date('2026-10-20T18:30:00.000Z'));
    expect(
      sqlArgs.some(
        (v) => v instanceof Date && v < new Date('2026-10-20T18:30:00.000Z'),
      ),
    ).toBe(false);
    expect(whereOf(t.prisma.stockTransferLine.findMany)).toMatchObject({
      transfer: { createdAt: { gte: new Date('2026-10-20T00:00:00.000Z') } },
    });
  });

  it('an outlet without inventory automation is off, with nothing read', async () => {
    const t = setup({ automationOn: false });
    jest.mocked(hqScope).mockResolvedValue({
      reportable: [
        {
          businessId: 'store-1',
          name: 'Andheri',
          kind: 'store',
          coverage: 'covered',
          timeZone: 'UTC',
        },
      ],
      outlets: [
        { businessId: 'store-1', name: 'Andheri', coverage: 'covered' },
      ],
    } as never);
    const out = await t.service.hqSuggestions('fr-1', 'u-1', {}, NOW);
    expect(out.outlets[0]).toMatchObject({ state: 'off', needCount: 0 });
    expect(t.prisma.autoReorderRule.findMany).not.toHaveBeenCalled();
  });
});
