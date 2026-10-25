import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// GRN v2 on the money path (RX-04, retail-ERP plan §6 lane A): landed cost
// spread before the weighted average, partial receipts, the receipt-cost
// guard on owner-approved POs, damaged and variance values, idempotent
// retries, the supplier invoice, direct receipts without a PO and the scan
// lookup (catalog variant → stock link → PO line).
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));
jest.mock('src/lib/billing/guest-feature', () => {
  const testing = jest.requireActual<typeof GuestFeatureTesting>(
    'src/lib/billing/guest-feature.testing',
  );
  return {
    ...jest.requireActual<object>('src/lib/billing/guest-feature'),
    loadGuestFeatureState: jest.fn(() =>
      Promise.resolve(testing.grantedGuestAccess()),
    ),
  };
});
// The catalog reads (menu rows, `catalog_codes`) are the catalog module's
// own tested SQL; here they answer from a fixed kurta with two variants.
const KURTA = {
  id: 'kurta',
  name: 'Linen kurta',
  taxCode: '6205',
  variantAxes: [{ key: 'size', label: 'Size' }],
  variants: [
    {
      id: 'v-m',
      values: { size: 'M' },
      sku: 'KUR-M',
      barcode: '2000000000015',
    },
    {
      id: 'v-l',
      values: { size: 'L' },
      sku: 'KUR-L',
      barcode: '2000000000022',
    },
  ],
};
jest.mock('src/modules/catalog', () => ({
  ...jest.requireActual<object>('src/modules/catalog'),
  readPricingMenu: jest.fn(async () => ({ items: [KURTA] })),
  readByCode: jest.fn(async (_db: unknown, _b: string, code: string) => {
    const v = KURTA.variants.find((x) => x.barcode === code || x.sku === code);
    return v ? { item: KURTA, variantId: v.id } : undefined;
  }),
}));

import { USER_ROLES } from '@ocopus/domain';
import { PurchaseOrderService } from './purchase-order.service';
import { GoodsReceiptService } from './goods-receipt.service';
import { SupplierService } from './supplier.service';
import { createFakePoDb } from '../../../test/helpers/fake-po-db';

const MGR = { userId: 'u-mgr', name: 'Meera', role: USER_ROLES.MANAGER };
const OWNER = {
  userId: 'u-own',
  name: 'Omkar',
  role: USER_ROLES.RESTAURANT_OWNER,
};
const STAFF = { userId: 'u-staff', name: 'Asha', role: USER_ROLES.STAFF };

function setup(opts: { approved?: boolean; tolerance?: number } = {}) {
  const db = createFakePoDb({
    items: [
      {
        id: 'paneer',
        businessId: 'r-A',
        name: 'Paneer',
        stockBase: '0',
        avgCostBase: '0',
        displayUnit: 'kg',
        baseUnit: 'g',
      },
      {
        id: 'onion',
        businessId: 'r-A',
        name: 'Onion',
        stockBase: '0',
        avgCostBase: '0',
        displayUnit: 'kg',
        baseUnit: 'g',
      },
      {
        id: 'coke',
        businessId: 'r-A',
        name: 'Coke can',
        stockBase: '10',
        avgCostBase: '25',
        displayUnit: 'piece',
        baseUnit: 'pc',
      },
      {
        id: 'flour',
        businessId: 'r-A',
        name: 'Flour',
        stockBase: '0',
        avgCostBase: '0',
        displayUnit: 'kg',
        baseUnit: 'g',
        units: [{ name: 'Bag', factorBase: '25000' }],
      },
      {
        id: 'kurta-m',
        businessId: 'r-A',
        name: 'Kurta M stock',
        stockBase: '0',
        avgCostBase: '0',
        displayUnit: 'piece',
        baseUnit: 'pc',
      },
      {
        id: 'napkins',
        businessId: 'r-A',
        name: 'Napkins',
        stockBase: '0',
        avgCostBase: '0',
        displayUnit: 'piece',
        baseUnit: 'pc',
        trackStock: false,
      },
      {
        id: 'foreign',
        businessId: 'r-B',
        name: 'Theirs',
        stockBase: '0',
        avgCostBase: '0',
        displayUnit: 'piece',
        baseUnit: 'pc',
      },
    ],
    restaurants: [
      {
        id: 'r-A',
        enabledFeatures: ['inventory'],
        settings:
          opts.tolerance != null
            ? { inventory: { receiptCostTolerancePct: opts.tolerance } }
            : {},
      },
    ],
    suppliers: [
      { id: 's-1', businessId: 'r-A', name: 'Fresh Farms' },
      { id: 's-old', businessId: 'r-A', name: 'Gone', status: 'inactive' },
      { id: 's-B', businessId: 'r-B', name: 'Theirs' },
    ],
    pos: [
      {
        id: 'po-1',
        businessId: 'r-A',
        status: 'sent',
        supplierId: 's-1',
        ...(opts.approved && {
          approvedAt: new Date('2026-10-20T05:00:00Z'),
          approvedBy: 'u-own',
        }),
        lines: [
          {
            id: 'poi-1',
            inventoryItemId: 'paneer',
            quantity: '10',
            unitPrice: '380',
            unit: 'kg',
            factorBase: '1000',
          },
          {
            id: 'poi-2',
            inventoryItemId: 'onion',
            quantity: '20',
            unitPrice: '40',
            unit: 'kg',
            factorBase: '1000',
          },
          {
            id: 'poi-3',
            inventoryItemId: 'coke',
            quantity: '24',
            unitPrice: '28',
            unit: 'piece',
            factorBase: '1',
          },
          {
            id: 'poi-4',
            inventoryItemId: 'kurta-m',
            quantity: '5',
            unitPrice: '450',
            unit: 'piece',
            factorBase: '1',
            catalogItemId: 'kurta',
            variantId: 'v-m',
          } as never,
        ],
      },
    ],
  });
  // The kurta's M variant is linked to `kurta-m`; L has no stock link.
  db.client.recipe.findMany = jest.fn(async () => [
    {
      ownerType: 'catalog_option',
      menuItemId: 'kurta',
      optionId: 'v-m',
      lines: [{ inventoryItemId: 'kurta-m' }],
    },
  ]);
  const availability = { recompute: jest.fn().mockResolvedValue([]) };
  const events = { emit: jest.fn() };
  const suppliers = new SupplierService(db.client);
  const po = new PurchaseOrderService(
    db.client,
    availability as never,
    events as never,
    suppliers,
  );
  const grn = new GoodsReceiptService(
    db.client,
    availability as never,
    events as never,
    suppliers,
  );
  return { db, po, grn };
}

const line = (
  id: string,
  qty: number,
  extra: Record<string, unknown> = {},
) => ({
  purchaseOrderItemId: id,
  receivedQuantity: qty,
  ...extra,
});

describe('GRN v2: landed cost into the weighted average (RX-04)', () => {
  it('freight + other by value: ₹460 over ₹3,800 + ₹800 → 380.00 + 80.00; WAC learns the landed cost', async () => {
    const t = setup();
    const res = await t.po.receiveItems(
      'r-A',
      'po-1',
      {
        items: [line('poi-1', 10), line('poi-2', 20)],
        freightAmount: 300,
        otherCharges: 160,
        supplierInvoiceNo: 'FF/2026/4471',
        supplierInvoiceDate: '2026-10-20',
        idempotencyKey: 'k1',
      },
      MGR,
    );
    expect(t.db.receiptLines.map((l) => l.landedCost)).toEqual([
      '380.00',
      '80.00',
    ]);
    // (3,800 + 380) / 10,000 g and (800 + 80) / 20,000 g.
    expect(t.db.avgOf('paneer')).toBe('0.418000');
    expect(t.db.avgOf('onion')).toBe('0.044000');
    // The ledger posts in item-id order (onion, paneer).
    expect(t.db.ledger.map((l) => l.value)).toEqual(['880.00', '4180.00']);
    expect(t.db.receipts[0]).toMatchObject({
      kind: 'po',
      number: 1,
      supplierId: 's-1',
      supplierInvoiceNo: 'FF/2026/4471',
      goodsValue: '4600.00',
      freightAmount: '300.00',
      otherCharges: '160.00',
      landedValue: '5060.00',
      landedBasis: 'value',
    });
    expect((t.db.receipts[0].supplierInvoiceDate as Date).toISOString()).toBe(
      '2026-10-20T00:00:00.000Z',
    );
    expect(res.receipt).toMatchObject({
      grnNumber: 'GRN-0001',
      kind: 'po',
      supplier: { id: 's-1', name: 'Fresh Farms' },
      supplierInvoiceDate: '2026-10-20',
      landedValue: '5060.00',
      value: '4600.00',
    });
    expect(res.receipt?.lines[0]).toMatchObject({
      landedCost: '380.00',
      landedUnitCost: '418.0000',
    });
  });

  it('by quantity: ₹460 over 10 kg and 20 kg → 153.33 + 306.67 (sums exactly)', async () => {
    const t = setup();
    await t.po.receiveItems(
      'r-A',
      'po-1',
      {
        items: [line('poi-1', 10), line('poi-2', 20)],
        freightAmount: 460,
        landedBasis: 'qty',
      },
      MGR,
    );
    expect(t.db.receiptLines.map((l) => l.landedCost)).toEqual([
      '153.33',
      '306.67',
    ]);
    expect(t.db.receipts[0].landedBasis).toBe('qty');
  });

  it('charges are a cost action: STAFF 403; charges with nothing stocked are 422 GRN_LANDED_NO_LINES', async () => {
    const t = setup();
    await expect(
      t.po.receiveItems(
        'r-A',
        'po-1',
        { items: [line('poi-1', 10)], freightAmount: 50 },
        STAFF,
      ),
    ).rejects.toMatchObject({ response: { code: 'STOCK_ACTION_NOT_ALLOWED' } });
    await expect(
      t.po.receiveItems(
        'r-A',
        'po-1',
        {
          items: [
            line('poi-1', 0, { closeShort: true, reasonCode: 'not_needed' }),
          ],
          freightAmount: 50,
        },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'GRN_LANDED_NO_LINES' } });
    expect(t.db.ledger).toHaveLength(0);
  });
});

describe('GRN v2: partial, damaged, variance and idempotency', () => {
  it('partial receipts number GRN-0001, GRN-0002; a retry posts once', async () => {
    const t = setup();
    const body = { items: [line('poi-3', 12)], idempotencyKey: 'k-a' };
    await t.po.receiveItems('r-A', 'po-1', body, MGR);
    const again = await t.po.receiveItems('r-A', 'po-1', body, MGR);
    expect(again.idempotentReplay).toBe(true);
    expect(t.db.ledger).toHaveLength(1);
    expect(t.db.stockOf('coke')).toBe('22.000');
    const second = await t.po.receiveItems(
      'r-A',
      'po-1',
      { items: [line('poi-3', 12)], idempotencyKey: 'k-b' },
      MGR,
    );
    expect(second.receipt?.grnNumber).toBe('GRN-0002');
    expect(t.db.line('poi-3').closedAt).toBeInstanceOf(Date);
    // 10 at ₹25 + 24 at ₹28 = ₹922 over 34.
    expect(t.db.avgOf('coke')).toBe('27.117647');
  });

  it('the same key with another body (e.g. freight added) is 409', async () => {
    const t = setup();
    await t.po.receiveItems(
      'r-A',
      'po-1',
      { items: [line('poi-3', 12)], idempotencyKey: 'k-a' },
      MGR,
    );
    await expect(
      t.po.receiveItems(
        'r-A',
        'po-1',
        {
          items: [line('poi-3', 12)],
          idempotencyKey: 'k-a',
          freightAmount: 10,
        },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  });

  it('damaged: 20 good + 4 damaged of 24 → 20 stocked, ₹112 damaged, line stays open', async () => {
    const t = setup();
    const res = await t.po.receiveItems(
      'r-A',
      'po-1',
      { items: [line('poi-3', 20, { damagedQuantity: 4 })] },
      MGR,
    );
    expect(t.db.stockOf('coke')).toBe('30.000');
    expect(t.db.receiptLines[0]).toMatchObject({
      damagedQty: '4.000',
      damagedValue: '112.00',
      verdict: 'short_open',
      varianceValue: '0.00',
    });
    expect(t.db.receipts[0].damagedValue).toBe('112.00');
    expect(t.db.line('poi-3').closedAt).toBeNull();
    expect(res.receipt?.damagedValue).toBe('112.00');
  });

  it('all of it damaged: nothing stocked, recorded and valued', async () => {
    const t = setup();
    await t.po.receiveItems(
      'r-A',
      'po-1',
      { items: [line('poi-3', 0, { damagedQuantity: 24 })] },
      MGR,
    );
    expect(t.db.ledger).toHaveLength(0);
    expect(t.db.receiptLines[0].damagedValue).toBe('672.00');
  });

  it('closed short at 9 of 10 kg: variance −₹380.00 at the PO price', async () => {
    const t = setup();
    await t.po.receiveItems(
      'r-A',
      'po-1',
      {
        items: [
          line('poi-1', 9, { closeShort: true, reasonCode: 'supplier_short' }),
        ],
      },
      MGR,
    );
    expect(t.db.receiptLines[0]).toMatchObject({
      verdict: 'short_closed',
      varianceValue: '-380.00',
    });
  });

  it('a future supplier invoice date is 422 GRN_INVOICE_INVALID', async () => {
    const t = setup();
    await expect(
      t.po.receiveItems(
        'r-A',
        'po-1',
        { items: [line('poi-3', 1)], supplierInvoiceDate: '2999-01-01' },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'GRN_INVOICE_INVALID' } });
    await expect(
      t.po.receiveItems(
        'r-A',
        'po-1',
        { items: [line('poi-3', 1)], supplierInvoiceDate: '2026-02-30' },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'GRN_INVOICE_INVALID' } });
  });
});

describe('GRN v2: receipt cost vs the owner-approved PO price', () => {
  it('approved PO: a manager can bill up to +2 % (₹387.60), not above', async () => {
    const t = setup({ approved: true });
    await expect(
      t.po.receiveItems(
        'r-A',
        'po-1',
        { items: [line('poi-1', 10, { unitCost: 387.61 })] },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'GRN_COST_ABOVE_PO',
        details: {
          purchaseOrderItemId: 'poi-1',
          poPrice: '380.0000',
          maxPrice: '387.6000',
        },
      },
    });
    expect(t.db.ledger).toHaveLength(0);
    await t.po.receiveItems(
      'r-A',
      'po-1',
      { items: [line('poi-1', 10, { unitCost: 387.6 })] },
      MGR,
    );
    expect(t.db.receipts[0].costOverrideBy).toBeNull();
  });

  it('a manager cannot override (403); an owner must give a note (422), then it is recorded', async () => {
    const t = setup({ approved: true });
    const body = { items: [line('poi-1', 10, { unitCost: 420 })] };
    await expect(
      t.po.receiveItems(
        'r-A',
        'po-1',
        { ...body, costOverride: true, costOverrideNote: 'x' },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'STOCK_ACTION_NOT_ALLOWED' } });
    await expect(
      t.po.receiveItems('r-A', 'po-1', body, OWNER),
    ).rejects.toMatchObject({ response: { code: 'GRN_COST_ABOVE_PO' } });
    await expect(
      t.po.receiveItems('r-A', 'po-1', { ...body, costOverride: true }, OWNER),
    ).rejects.toMatchObject({
      response: { code: 'GRN_OVERRIDE_NOTE_REQUIRED' },
    });
    const res = await t.po.receiveItems(
      'r-A',
      'po-1',
      { ...body, costOverride: true, costOverrideNote: 'Milk price rise' },
      OWNER,
    );
    expect(t.db.receipts[0]).toMatchObject({
      costOverrideBy: 'u-own',
      costOverrideNote: 'Milk price rise',
    });
    expect(res.receipt?.costOverride).toEqual({
      by: 'u-own',
      note: 'Milk price rise',
    });
    expect(t.db.avgOf('paneer')).toBe('0.420000');
  });

  it('the tolerance comes from settings; a PO that needed no approval is not capped', async () => {
    const strict = setup({ approved: true, tolerance: 0 });
    await expect(
      strict.po.receiveItems(
        'r-A',
        'po-1',
        { items: [line('poi-1', 10, { unitCost: 380.01 })] },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'GRN_COST_ABOVE_PO' } });
    const open = setup();
    await open.po.receiveItems(
      'r-A',
      'po-1',
      { items: [line('poi-1', 10, { unitCost: 500 })] },
      MGR,
    );
    expect(open.db.avgOf('paneer')).toBe('0.500000');
  });
});

describe('GRN v2: direct receipts without a PO', () => {
  const direct = (extra: Record<string, unknown> = {}) => ({
    supplierId: 's-1',
    supplierInvoiceNo: 'INV-77',
    supplierInvoiceDate: '2026-10-21',
    lines: [
      { inventoryItemId: 'flour', unit: 'Bag', quantity: 2, unitCost: 900 },
      { inventoryItemId: 'coke', quantity: 14, unitCost: 30 },
    ],
    freightAmount: 120,
    idempotencyKey: 'd-1',
    ...extra,
  });

  it('stocks at the landed cost, numbered and keyed; a retry posts once', async () => {
    const t = setup();
    const res = await t.grn.createDirect('r-A', direct() as never, MGR);
    // Values 1,800 and 420; ₹120 by value → 97.30 + 22.70.
    expect(t.db.receiptLines.map((l) => l.landedCost)).toEqual([
      '97.30',
      '22.70',
    ]);
    expect(t.db.stockOf('flour')).toBe('50000.000');
    expect(t.db.avgOf('flour')).toBe('0.037946');
    // 10 at ₹25 + 14 at (420 + 22.70) / 14.
    expect(t.db.stockOf('coke')).toBe('24.000');
    expect(res.receipt).toMatchObject({
      kind: 'direct',
      grnNumber: 'GRN-0001',
      purchaseOrderId: null,
      supplier: { id: 's-1' },
      supplierInvoiceNo: 'INV-77',
      value: '2220.00',
      landedValue: '2340.00',
    });
    expect(res.receipt.lines[0]).toMatchObject({
      purchaseOrderItemId: null,
      unit: 'Bag',
      qty: '2.000',
      qtyBase: '50000.000',
    });
    const again = await t.grn.createDirect('r-A', direct() as never, MGR);
    expect(again.idempotentReplay).toBe(true);
    expect(t.db.ledger).toHaveLength(2);
    await expect(
      t.grn.createDirect('r-A', direct({ freightAmount: 0 }) as never, MGR),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    expect(t.db.audits.at(-1)).toMatchObject({
      resource: 'goods_receipt',
      details: { action: 'receive_direct', grnNumber: 'GRN-0001' },
    });
  });

  it('a catalog variant line goes to its stock link; an unlinked variant is 422', async () => {
    const t = setup();
    const res = await t.grn.createDirect(
      'r-A',
      {
        supplierId: 's-1',
        lines: [
          {
            catalogItemId: 'kurta',
            variantId: 'v-m',
            quantity: 3,
            unitCost: 450,
          },
        ],
      } as never,
      MGR,
    );
    expect(t.db.stockOf('kurta-m')).toBe('3.000');
    expect(res.receipt.lines[0]).toMatchObject({
      catalogItemId: 'kurta',
      variantId: 'v-m',
      description: 'Linen kurta · M',
    });
    await expect(
      t.grn.createDirect(
        'r-A',
        {
          supplierId: 's-1',
          lines: [
            {
              catalogItemId: 'kurta',
              variantId: 'v-l',
              quantity: 1,
              unitCost: 450,
            },
          ],
        } as never,
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'PO_VARIANT_NO_STOCK_LINK' } });
  });

  it('refuses STAFF, archived and other-business suppliers, other-business items, duplicates', async () => {
    const t = setup();
    await expect(
      t.grn.createDirect('r-A', direct() as never, STAFF),
    ).rejects.toMatchObject({ response: { code: 'STOCK_ACTION_NOT_ALLOWED' } });
    for (const supplierId of ['s-old', 's-B']) {
      await expect(
        t.grn.createDirect(
          'r-A',
          direct({ supplierId, idempotencyKey: undefined }) as never,
          MGR,
        ),
      ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
    }
    await expect(
      t.grn.createDirect(
        'r-A',
        direct({
          idempotencyKey: undefined,
          lines: [{ inventoryItemId: 'foreign', quantity: 1, unitCost: 1 }],
        }) as never,
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'GRN_LINE_INVALID', details: { reason: 'unknown' } },
    });
    await expect(
      t.grn.createDirect(
        'r-A',
        direct({
          idempotencyKey: undefined,
          lines: [
            { inventoryItemId: 'coke', quantity: 1, unitCost: 1 },
            { inventoryItemId: 'coke', quantity: 2, unitCost: 1 },
          ],
        }) as never,
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'GRN_LINE_INVALID', details: { reason: 'duplicate' } },
    });
    expect(t.db.ledger).toHaveLength(0);
  });

  it('an untracked item is recorded but not stocked, and carries no freight', async () => {
    const t = setup();
    await t.grn.createDirect(
      'r-A',
      {
        supplierId: 's-1',
        freightAmount: 50,
        lines: [
          { inventoryItemId: 'napkins', quantity: 100, unitCost: 1 },
          { inventoryItemId: 'coke', quantity: 2, unitCost: 25 },
        ],
      } as never,
      MGR,
    );
    expect(t.db.receiptLines.map((l) => l.landedCost)).toEqual([
      '0.00',
      '50.00',
    ]);
    expect(t.db.ledger).toHaveLength(1);
  });
});

describe('GRN v2: scan lookup', () => {
  it('a variant barcode → its stock item and the PO line ordering that variant', async () => {
    const t = setup();
    const r = await t.grn.lookup('r-A', '2000000000015', 'po-1', true);
    expect(r).toMatchObject({
      inventoryItemId: 'kurta-m',
      catalogItemId: 'kurta',
      variantId: 'v-m',
      description: 'Linen kurta · M',
      purchaseOrderItemId: 'poi-4',
      unit: 'piece',
    });
  });

  it('an unlinked variant is 422; an unknown code is 404 GRN_CODE_NOT_FOUND', async () => {
    const t = setup();
    await expect(
      t.grn.lookup('r-A', 'KUR-L', undefined, true),
    ).rejects.toMatchObject({ response: { code: 'PO_VARIANT_NO_STOCK_LINK' } });
    await expect(
      t.grn.lookup('r-A', 'nope', undefined, true),
    ).rejects.toMatchObject({ response: { code: 'GRN_CODE_NOT_FOUND' } });
  });

  it('falls back to the stock item’s own barcode; not on the PO → no line; STAFF see no cost', async () => {
    const t = setup();
    const base = t.db.client.inventoryItem.findFirst.getMockImplementation()!;
    t.db.client.inventoryItem.findFirst = jest.fn(async (args: any) =>
      args.where.OR
        ? args.where.businessId === 'r-A'
          ? { id: 'flour' }
          : null
        : base(args),
    );
    const r = await t.grn.lookup('r-A', '8901234567890', 'po-1', false);
    expect(r).toMatchObject({
      inventoryItemId: 'flour',
      purchaseOrderItemId: null,
      lastUnitCost: null,
      catalogItemId: null,
    });
  });

  it('another business’s PO is 404', async () => {
    const t = setup();
    t.db.pos.push({ id: 'po-B', businessId: 'r-B', status: 'sent' });
    await expect(
      t.grn.lookup('r-A', '2000000000015', 'po-B', true),
    ).rejects.toBeInstanceOf(Error);
  });
});

describe('GRN v2: list and read', () => {
  it('lists PO and direct receipts newest first, scoped to the business', async () => {
    const t = setup();
    await t.po.receiveItems('r-A', 'po-1', { items: [line('poi-3', 2)] }, MGR);
    await t.grn.createDirect(
      'r-A',
      {
        supplierId: 's-1',
        lines: [{ inventoryItemId: 'coke', quantity: 1, unitCost: 20 }],
      } as never,
      MGR,
    );
    const all = await t.grn.list('r-A', { limit: 50, offset: 0 }, true);
    expect(all.total).toBe(2);
    expect(all.receipts.map((r) => r.grnNumber)).toEqual([
      'GRN-0002',
      'GRN-0001',
    ]);
    const staff = await t.grn.list('r-A', { limit: 50, offset: 0 }, false);
    expect(staff.receipts[0].value).toBeNull();
    expect(staff.receipts[0].lines[0].unitCost).toBeNull();
    expect(
      (await t.grn.list('r-B', { limit: 50, offset: 0 }, true)).total,
    ).toBe(0);
    await expect(
      t.grn.findById('r-B', t.db.receipts[0].id, true),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('GRN v2: review hardening', () => {
  it('a direct GRN above the PO approval threshold needs an owner', async () => {
    const t = setup();
    const body = {
      supplierId: 's-1',
      lines: [{ inventoryItemId: 'coke', quantity: 100, unitCost: 30 }],
    };
    // Threshold ₹2,000 (settings), receipt ₹3,000.
    const withThreshold = createThresholdSetup(2000);
    await expect(
      withThreshold.grn.createDirect('r-A', body as never, MGR),
    ).rejects.toMatchObject({ response: { code: 'GRN_APPROVAL_REQUIRED' } });
    expect(withThreshold.db.ledger).toHaveLength(0);
    await withThreshold.grn.createDirect('r-A', body as never, OWNER);
    expect(withThreshold.db.ledger).toHaveLength(1);
    // Threshold off (0): a manager posts it.
    await t.grn.createDirect('r-A', body as never, MGR);
    expect(t.db.ledger).toHaveLength(1);
  });

  it('without charges the average learns the invoice price, not the rounded line value (₹0.004 a piece)', async () => {
    const t = setup();
    await t.grn.createDirect(
      'r-A',
      {
        supplierId: 's-1',
        lines: [{ inventoryItemId: 'kurta-m', quantity: 1, unitCost: 0.004 }],
      } as never,
      MGR,
    );
    expect(t.db.receiptLines[0]).toMatchObject({
      value: '0.00',
      unitCostBase: '0.004000',
    });
    expect(t.db.avgOf('kurta-m')).toBe('0.004000');
  });

  it('a receipt too large for the money columns is 422, not a database error', async () => {
    const t = setup();
    await expect(
      t.grn.createDirect(
        'r-A',
        {
          supplierId: 's-1',
          lines: [
            {
              inventoryItemId: 'coke',
              quantity: 1_000_000,
              unitCost: 10_000_000,
            },
          ],
        } as never,
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'GRN_LINE_INVALID', details: { reason: 'too_large' } },
    });
  });

  it('STAFF do not see an owner’s override note (it may name a price)', async () => {
    const t = setup({ approved: true });
    await t.po.receiveItems(
      'r-A',
      'po-1',
      {
        items: [line('poi-1', 10, { unitCost: 420 })],
        costOverride: true,
        costOverrideNote: 'Supplier raised to 420',
      },
      OWNER,
    );
    const staff = await t.grn.list('r-A', { limit: 10, offset: 0 }, false);
    expect(staff.receipts[0].costOverride).toBeNull();
    const own = await t.grn.list('r-A', { limit: 10, offset: 0 }, true);
    expect(own.receipts[0].costOverride?.note).toBe('Supplier raised to 420');
  });
});

/** The same fixture with a PO approval threshold (₹). */
function createThresholdSetup(threshold: number) {
  const t = setup();
  const settings = { inventory: { poApprovalThreshold: threshold } };
  const findUnique = t.db.client.business.findUnique.getMockImplementation()!;
  t.db.client.business.findUnique = jest.fn(async (args: any) => {
    const row = await findUnique(args);
    return row ? { ...row, settings } : row;
  });
  const findFirst = t.db.client.business.findFirst?.getMockImplementation?.();
  if (findFirst) {
    t.db.client.business.findFirst = jest.fn(async (args: any) => {
      const row = await findFirst(args);
      return row ? { ...row, settings } : row;
    });
  }
  return t;
}
