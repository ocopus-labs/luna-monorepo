import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// RX-03 PO v2 through the service (money path): catalog grid lines resolved
// to each variant's stock item, the server's tax split (intra vs inter) and
// totals, re-split when the supplier changes, GST validation, and owner
// approval above the threshold.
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
jest.mock('src/modules/catalog', () => ({
  withCatalogScope: jest.requireActual<{ withCatalogScope: unknown }>(
    'src/modules/catalog',
  ).withCatalogScope,
  readPricingMenu: jest.fn(),
  readItemsPage: jest.fn(),
}));

import { USER_ROLES } from '@ocopus/domain';
import { readPricingMenu } from 'src/modules/catalog';
import { PurchaseOrderService } from './purchase-order.service';
import { SupplierService } from './supplier.service';
import { createFakePoDb } from '../../../test/helpers/fake-po-db';

const MGR = { userId: 'u-mgr', name: 'Meera', role: USER_ROLES.MANAGER };
const OWNER = {
  userId: 'u-own',
  name: 'Omkar',
  role: USER_ROLES.RESTAURANT_OWNER,
};
const GSTIN_MH = '27AAPFU0939F1ZV';

const KURTA = {
  id: 'kurta',
  name: 'Linen kurta',
  taxCode: '6205',
  variantAxes: [
    { key: 'size', label: 'Size' },
    { key: 'colour', label: 'Colour' },
  ],
  variants: [
    { id: 'v-m', values: { size: 'M', colour: 'Navy' } },
    { id: 'v-l', values: { size: 'L', colour: 'Navy' } },
    { id: 'v-xl', values: { size: 'XL', colour: 'Navy' } },
  ],
};

function setup(opts: { gst?: boolean; threshold?: number } = {}) {
  const piece = (id: string, name: string) => ({
    id,
    businessId: 'r-A',
    name,
    stockBase: '0',
    avgCostBase: '400',
    displayUnit: 'piece',
    baseUnit: 'pc',
  });
  const db = createFakePoDb({
    items: [
      piece('st-m', 'Kurta Navy M'),
      piece('st-l', 'Kurta Navy L'),
      piece('st-xl', 'Kurta Navy XL'),
      {
        id: 'flour',
        businessId: 'r-A',
        name: 'Flour',
        stockBase: '0',
        avgCostBase: '0.04',
        displayUnit: 'kg',
        baseUnit: 'g',
      },
      { ...piece('theirs', 'Theirs'), businessId: 'r-B' },
    ],
    restaurants: [
      {
        id: 'r-A',
        enabledFeatures: ['inventory'],
        settings: {
          ...(opts.gst !== false && {
            tax: {
              regime: 'gst_india',
              registrationNumber: GSTIN_MH,
              defaultTaxRate: 18,
            },
          }),
          inventory: { poApprovalThreshold: opts.threshold ?? 0 },
        },
      },
    ],
    suppliers: [
      {
        id: 's-mh',
        businessId: 'r-A',
        name: 'Pune Textiles',
        stateCode: '27',
        taxId: '27AAPFU0939F1ZV',
      },
      {
        id: 's-ka',
        businessId: 'r-A',
        name: 'Bengaluru Mills',
        stateCode: '29',
        taxId: '29AAGCB7383J1Z4',
      },
      // No GSTIN (QA INV-2), and one whose GSTIN fails the checksum.
      {
        id: 's-unreg',
        businessId: 'r-A',
        name: 'Local Tailor',
        stateCode: '27',
      },
      {
        id: 's-typo',
        businessId: 'r-A',
        name: 'Typo Traders',
        stateCode: '27',
        taxId: '27AAPFU0939F1ZX',
      },
    ],
    pos: [],
  });
  // Stock links: each variant's own stock item (CAT-9 option recipes); XL
  // isn't linked. Scoped by business like the real query.
  const recipes = [
    {
      businessId: 'r-A',
      ownerType: 'catalog_option',
      menuItemId: 'kurta',
      optionId: 'v-m',
      lines: [{ inventoryItemId: 'st-m' }],
    },
    {
      businessId: 'r-A',
      ownerType: 'catalog_option',
      menuItemId: 'kurta',
      optionId: 'v-l',
      lines: [{ inventoryItemId: 'st-l' }],
    },
    {
      businessId: 'r-B',
      ownerType: 'catalog_option',
      menuItemId: 'kurta',
      optionId: 'v-xl',
      lines: [{ inventoryItemId: 'theirs' }],
    },
  ];
  db.client.recipe = {
    findMany: jest.fn(async ({ where }: any) =>
      recipes.filter(
        (r) =>
          r.businessId === where.businessId &&
          where.menuItemId.in.includes(r.menuItemId),
      ),
    ),
  };
  (readPricingMenu as jest.Mock).mockImplementation(
    async (_db: unknown, businessId: string, ids: string[]) => ({
      items:
        businessId === 'r-A' ? [KURTA].filter((i) => ids.includes(i.id)) : [],
    }),
  );
  const service = new PurchaseOrderService(
    db.client,
    { recompute: jest.fn().mockResolvedValue([]) } as never,
    { emit: jest.fn() } as never,
    new SupplierService(db.client),
  );
  return { db, service };
}

const grid = (qty: Record<string, number>, price = 1200) =>
  Object.entries(qty).map(([variantId, quantity]) => ({
    catalogItemId: 'kurta',
    variantId,
    quantity,
    unitPrice: price,
  }));

describe('RX-03 PO v2: catalog grid lines', () => {
  it('size × colour cells become one line per variant on its own stock item, with HSN and label', async () => {
    const t = setup();
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      { supplierId: 's-mh', items: grid({ 'v-m': 10, 'v-l': 6 }) },
      MGR,
    );
    expect(
      po.lines.map((l) => [l.inventoryItemId, l.quantity, l.variantId]),
    ).toEqual([
      ['st-m', '10.000', 'v-m'],
      ['st-l', '6.000', 'v-l'],
    ]);
    expect(po.lines[0]).toMatchObject({
      catalogItemId: 'kurta',
      description: 'Linen kurta · M / Navy',
      hsnCode: '6205',
      // ₹1,200 a piece: the apparel 5 % slab (TAX-1), on the supplier's price.
      gstRate: '5.00',
    });
  });

  it('a variant not linked to one stock item here is 422 PO_VARIANT_NO_STOCK_LINK (another business’s link never counts)', async () => {
    const t = setup();
    await expect(
      t.service.create('r-A', { items: grid({ 'v-m': 1, 'v-xl': 2 }) }, MGR),
    ).rejects.toMatchObject({
      response: {
        code: 'PO_VARIANT_NO_STOCK_LINK',
        details: { index: 1, variantId: 'v-xl' },
      },
    });
    expect(t.db.pos).toHaveLength(0);
  });

  it('a line names a stock item or a product, not both', async () => {
    const t = setup();
    await expect(
      t.service.create(
        'r-A',
        {
          items: [
            {
              inventoryItemId: 'st-m',
              catalogItemId: 'kurta',
              variantId: 'v-m',
              quantity: 1,
            },
          ],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'PO_CATALOG_ITEM_INVALID',
        details: { reason: 'one_of' },
      },
    });
  });
});

describe('RX-03 PO v2: the server splits GST from the supplier’s state', () => {
  it('a supplier in the outlet’s state: CGST + SGST, per head, total = taxable + heads', async () => {
    const t = setup();
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      // 7 × ₹333.33 = ₹2,333.31 taxable at 5 %: 58.33275 → 58.33 each half.
      { supplierId: 's-mh', items: grid({ 'v-m': 7 }, 333.33) },
      MGR,
    );
    expect(po).toMatchObject({
      supplyType: 'intra',
      placeOfSupply: '27',
      supplierStateCode: '27',
      taxableAmount: '2333.31',
      cgstAmount: '58.33',
      sgstAmount: '58.33',
      igstAmount: '0.00',
      totalAmount: '2449.97',
    });
  });

  it('a supplier in another state: IGST', async () => {
    const t = setup();
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      { supplierId: 's-ka', items: grid({ 'v-m': 7 }, 333.33) },
      MGR,
    );
    expect(po).toMatchObject({
      supplyType: 'inter',
      igstAmount: '116.67',
      cgstAmount: '0.00',
      totalAmount: '2449.98',
    });
  });

  it('changing a draft’s supplier re-splits the stored lines (intra -> inter)', async () => {
    const t = setup();
    const { purchaseOrder: draft } = await t.service.create(
      'r-A',
      { supplierId: 's-mh', items: grid({ 'v-m': 10 }) },
      MGR,
    );
    expect(draft.cgstAmount).toBe('300.00');
    const po = await t.service.update(
      'r-A',
      draft.id,
      { supplierId: 's-ka' },
      MGR,
    );
    expect(po).toMatchObject({
      supplyType: 'inter',
      cgstAmount: '0.00',
      igstAmount: '600.00',
      totalAmount: '12600.00',
    });
    expect(po.lines[0]).toMatchObject({
      igstAmount: '600.00',
      cgstAmount: '0.00',
    });
  });

  it('a stock-item line keeps no GST unless a rate is given; a given rate must be a GST rate', async () => {
    const t = setup();
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      {
        supplierId: 's-mh',
        items: [
          { inventoryItemId: 'flour', quantity: 10, unit: 'kg', unitPrice: 40 },
          {
            inventoryItemId: 'st-m',
            quantity: 2,
            unitPrice: 100,
            gstRate: 18,
            hsnCode: '6205 00',
          },
        ],
      },
      MGR,
    );
    expect(po.lines[0]).toMatchObject({ gstRate: '0.00', cgstAmount: '0.00' });
    expect(po.lines[1]).toMatchObject({
      gstRate: '18.00',
      hsnCode: '620500',
      cgstAmount: '18.00',
    });
    expect(po.totalAmount).toBe('636.00');

    await expect(
      t.service.create(
        'r-A',
        { items: [{ inventoryItemId: 'st-m', quantity: 1, gstRate: 13 }] },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'PO_TAX_INVALID',
        details: { index: 0, field: 'gstRate' },
      },
    });
    await expect(
      t.service.create(
        'r-A',
        { items: [{ inventoryItemId: 'st-m', quantity: 1, hsnCode: '12345' }] },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PO_TAX_INVALID', details: { field: 'hsnCode' } },
    });
  });

  it('a business not on GST: no split, and a GST rate is refused', async () => {
    const t = setup({ gst: false });
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      { supplierId: 's-ka', items: grid({ 'v-m': 2 }, 500) },
      MGR,
    );
    expect(po).toMatchObject({
      supplyType: null,
      totalAmount: '1000.00',
      igstAmount: '0.00',
    });
    await expect(
      t.service.create(
        'r-A',
        { items: [{ inventoryItemId: 'st-m', quantity: 1, gstRate: 5 }] },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'PO_TAX_INVALID' } });
  });
});

describe('QA INV-2: an order to a supplier without a GSTIN carries no GST (as its bill)', () => {
  it('no heads, total = taxable; the line keeps the item’s rate', async () => {
    const t = setup();
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      // The report's case: 18 pcs at ₹900 → ₹16,200, no GST.
      { supplierId: 's-unreg', items: grid({ 'v-m': 10, 'v-l': 8 }, 900) },
      MGR,
    );
    expect(po).toMatchObject({
      supplyType: 'intra',
      taxableAmount: '16200.00',
      cgstAmount: '0.00',
      sgstAmount: '0.00',
      igstAmount: '0.00',
      totalAmount: '16200.00',
    });
    expect(
      po.lines.map((l) => [l.gstRate, l.cgstAmount, l.sgstAmount]),
    ).toEqual([
      ['5.00', '0.00', '0.00'],
      ['5.00', '0.00', '0.00'],
    ]);
    // What is stored is what is shown.
    expect(t.db.pos[0]).toMatchObject({
      cgstAmount: '0.00',
      sgstAmount: '0.00',
      igstAmount: '0.00',
    });
    expect(String(t.db.pos[0].totalAmount)).toMatch(/^16200(\.00)?$/);
  });

  it('a GSTIN that fails its checksum is not registered', async () => {
    const t = setup();
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      { supplierId: 's-typo', items: grid({ 'v-m': 10 }) },
      MGR,
    );
    expect(po).toMatchObject({ cgstAmount: '0.00', totalAmount: '12000.00' });
  });

  it('a given rate is kept but charges nothing until the supplier is registered', async () => {
    const t = setup();
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      {
        supplierId: 's-unreg',
        items: [
          { inventoryItemId: 'st-m', quantity: 2, unitPrice: 500, gstRate: 18 },
        ],
      },
      MGR,
    );
    expect(po.lines[0]).toMatchObject({
      gstRate: '18.00',
      cgstAmount: '0.00',
      igstAmount: '0.00',
    });
    expect(po.totalAmount).toBe('1000.00');
  });

  it('a draft without a supplier is an estimate with GST; picking an unregistered one drops it, a registered one restores it', async () => {
    const t = setup();
    const { purchaseOrder: draft } = await t.service.create(
      'r-A',
      { items: grid({ 'v-m': 10 }) },
      MGR,
    );
    expect(draft.totalAmount).toBe('12600.00');
    const unreg = await t.service.update(
      'r-A',
      draft.id,
      { supplierId: 's-unreg' },
      MGR,
    );
    expect(unreg).toMatchObject({
      cgstAmount: '0.00',
      sgstAmount: '0.00',
      totalAmount: '12000.00',
    });
    expect(unreg.lines[0]).toMatchObject({
      gstRate: '5.00',
      cgstAmount: '0.00',
    });
    const reg = await t.service.update(
      'r-A',
      draft.id,
      { supplierId: 's-mh' },
      MGR,
    );
    expect(reg).toMatchObject({
      cgstAmount: '300.00',
      sgstAmount: '300.00',
      totalAmount: '12600.00',
    });
  });

  it('send re-taxes: a GSTIN added to the supplier after the draft brings the heads back', async () => {
    const t = setup();
    const { purchaseOrder: draft } = await t.service.create(
      'r-A',
      { supplierId: 's-unreg', items: grid({ 'v-m': 10 }) },
      MGR,
    );
    expect(draft.totalAmount).toBe('12000.00');
    const sup = (await t.db.client.supplier.findFirst({
      where: { id: 's-unreg', businessId: 'r-A' },
    })) as { taxId?: string | null };
    sup.taxId = '27AAPFU0939F1ZV';
    const po = await t.service.markSent('r-A', draft.id, MGR);
    expect(po).toMatchObject({ cgstAmount: '300.00', totalAmount: '12600.00' });
  });

  it('owner approval compares the total without GST (₹12,000 under a ₹12,500 threshold sends)', async () => {
    const t = setup({ threshold: 12500 });
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      {
        supplierId: 's-unreg',
        status: 'sent',
        items: grid({ 'v-m': 10 }, 1200),
      },
      MGR,
    );
    expect(po).toMatchObject({ totalAmount: '12000.00', status: 'sent' });
  });

  it('a GSTIN added before sending brings GST back into the approval check (₹12,600 over ₹12,500 waits)', async () => {
    const t = setup({ threshold: 12500 });
    const { purchaseOrder: draft } = await t.service.create(
      'r-A',
      { supplierId: 's-unreg', items: grid({ 'v-m': 10 }, 1200) },
      MGR,
    );
    expect(draft.totalAmount).toBe('12000.00');
    const sup = (await t.db.client.supplier.findFirst({
      where: { id: 's-unreg', businessId: 'r-A' },
    })) as { taxId?: string | null };
    sup.taxId = '27AAPFU0939F1ZV';
    const po = await t.service.markSent('r-A', draft.id, MGR);
    expect(po).toMatchObject({
      totalAmount: '12600.00',
      status: 'pending_approval',
    });
  });

  it('editing a draft’s lines for an unregistered supplier keeps no heads', async () => {
    const t = setup();
    const { purchaseOrder: draft } = await t.service.create(
      'r-A',
      { supplierId: 's-unreg', items: grid({ 'v-m': 10 }) },
      MGR,
    );
    const po = await t.service.update(
      'r-A',
      draft.id,
      { items: grid({ 'v-m': 4, 'v-l': 6 }, 900) },
      MGR,
    );
    expect(po).toMatchObject({
      taxableAmount: '9000.00',
      cgstAmount: '0.00',
      sgstAmount: '0.00',
      totalAmount: '9000.00',
    });
    expect(po.lines.every((l) => l.gstRate === '5.00')).toBe(true);
  });

  it('an auto-reorder draft for an unregistered supplier carries no GST', async () => {
    const t = setup();
    // The reorder job's draft writer (private): the same resolve path.
    await (
      t.service as unknown as {
        createAutoReorderDraft: (
          b: string,
          s: string | null,
          items: unknown[],
        ) => Promise<void>;
      }
    ).createAutoReorderDraft('r-A', 's-unreg', [
      { inventoryItemId: 'st-m', quantity: 2, unitPrice: 500, gstRate: 18 },
    ]);
    const stored = t.db.pos[t.db.pos.length - 1]!;
    expect(stored).toMatchObject({
      source: 'auto_reorder',
      cgstAmount: '0.00',
      sgstAmount: '0.00',
      igstAmount: '0.00',
    });
    expect(String(stored.totalAmount)).toMatch(/^1000(\.00)?$/);
  });
});

describe('RX-03 PO v2: owner approval above the threshold', () => {
  it('a manager’s send above it waits; the owner approves and it goes out', async () => {
    const t = setup({ threshold: 10000 });
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      { supplierId: 's-mh', status: 'sent', items: grid({ 'v-m': 10 }) },
      MGR,
    );
    expect(po.status).toBe('pending_approval');
    expect(po.approval.requestedBy).toBe('u-mgr');
    expect(po.sentAt).toBeNull();

    // Not receivable, not approvable by a manager.
    await expect(
      t.service.receiveItems(
        'r-A',
        po.id,
        {
          items: [
            { purchaseOrderItemId: po.lines[0]!.id, receivedQuantity: 10 },
          ],
        },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'PO_NOT_RECEIVABLE' } });
    await expect(t.service.approve('r-A', po.id, MGR)).rejects.toMatchObject({
      response: { code: 'ROLE_REQUIRED' },
    });

    const approved = await t.service.approve('r-A', po.id, OWNER);
    expect(approved).toMatchObject({ status: 'sent' });
    expect(approved.approval.approvedBy).toBe('u-own');
    // Approving twice is a conflict, not a second send.
    await expect(t.service.approve('r-A', po.id, OWNER)).rejects.toMatchObject({
      response: { code: 'PO_STATUS_CHANGED' },
    });
  });

  it('at or under it a manager sends straight away; an owner above it is the approver', async () => {
    const t = setup({ threshold: 20000 });
    const small = await t.service.create(
      'r-A',
      { supplierId: 's-mh', status: 'sent', items: grid({ 'v-m': 10 }) },
      MGR,
    );
    expect(small.purchaseOrder.status).toBe('sent');
    const big = await t.service.create(
      'r-A',
      { supplierId: 's-mh', status: 'sent', items: grid({ 'v-m': 20 }) },
      OWNER,
    );
    expect(big.purchaseOrder.status).toBe('sent');
    expect(big.purchaseOrder.approval.approvedBy).toBe('u-own');
  });

  it('the total with GST is what is compared (₹12,000 + 5 % > ₹12,500)', async () => {
    const t = setup({ threshold: 12500 });
    const { purchaseOrder: draft } = await t.service.create(
      'r-A',
      { supplierId: 's-mh', items: grid({ 'v-m': 10 }) },
      MGR,
    );
    const po = await t.service.markSent('r-A', draft.id, MGR);
    expect(po.status).toBe('pending_approval');
  });

  it('exactly at the threshold sends; a paisa above waits', async () => {
    // 10 × ₹1,000 + 5 % = ₹10,500.00 exactly.
    const at = setup({ threshold: 10500 });
    const sent = await at.service.create(
      'r-A',
      { supplierId: 's-mh', status: 'sent', items: grid({ 'v-m': 10 }, 1000) },
      MGR,
    );
    expect(sent.purchaseOrder).toMatchObject({
      totalAmount: '10500.00',
      status: 'sent',
    });
    // ₹1,000.01 a piece: taxable 10,000.10; 2.5 % = 250.0025 → 250.00 a half.
    const above = await at.service.create(
      'r-A',
      {
        supplierId: 's-mh',
        status: 'sent',
        items: grid({ 'v-m': 10 }, 1000.01),
      },
      MGR,
    );
    expect(above.purchaseOrder.totalAmount).toBe('10500.10');
    expect(above.purchaseOrder.status).toBe('pending_approval');
  });

  it('send takes the PO row lock first (a concurrent draft edit can’t slip stale totals past approval)', async () => {
    const t = setup({ threshold: 100000 });
    const { purchaseOrder: draft } = await t.service.create(
      'r-A',
      { supplierId: 's-mh', items: grid({ 'v-m': 1 }) },
      MGR,
    );
    (t.db.client.$queryRaw as jest.Mock).mockClear();
    const findFirst = t.db.client.purchaseOrder.findFirst as jest.Mock;
    findFirst.mockClear();
    await t.service.markSent('r-A', draft.id, MGR);
    const lockCall = (t.db.client.$queryRaw as jest.Mock).mock.calls.find(
      (c: unknown[]) =>
        String((c[0] as string[]).join('?')).includes('FOR UPDATE'),
    );
    expect(lockCall).toBeDefined();
    expect(
      (t.db.client.$queryRaw as jest.Mock).mock.invocationCallOrder[
        (t.db.client.$queryRaw as jest.Mock).mock.calls.indexOf(lockCall!)
      ],
    ).toBeLessThan(findFirst.mock.invocationCallOrder[0]!);
  });

  it('send re-splits for the outlet’s current state (settings moved MH → KA: the MH supplier is now IGST)', async () => {
    const t = setup();
    const { purchaseOrder: draft } = await t.service.create(
      'r-A',
      { supplierId: 's-mh', items: grid({ 'v-m': 10 }) },
      MGR,
    );
    expect(draft.supplyType).toBe('intra');
    const biz = (await t.db.client.business.findUnique({
      where: { id: 'r-A' },
    })) as {
      settings: { tax: Record<string, unknown> };
    };
    biz.settings.tax = {
      regime: 'gst_india',
      registrationNumber: '29AAACR5055K1Z3',
      defaultTaxRate: 18,
    };
    const po = await t.service.markSent('r-A', draft.id, MGR);
    expect(po).toMatchObject({
      supplyType: 'inter',
      placeOfSupply: '29',
      igstAmount: '600.00',
      cgstAmount: '0.00',
      totalAmount: '12600.00',
    });
  });

  it('an agent (no role) waits like a manager', async () => {
    const t = setup({ threshold: 100 });
    const { purchaseOrder: draft } = await t.service.create(
      'r-A',
      { supplierId: 's-mh', items: grid({ 'v-m': 1 }) },
      MGR,
    );
    const po = await t.service.markSent('r-A', draft.id, {
      userId: 'agent',
      name: 'Assistant',
      role: null,
    });
    expect(po.status).toBe('pending_approval');
  });

  it('the owner rejects with a reason: back to draft, editable, and sendable again', async () => {
    const t = setup({ threshold: 100 });
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      { supplierId: 's-mh', status: 'sent', items: grid({ 'v-m': 1 }) },
      MGR,
    );
    await expect(
      t.service.reject('r-A', po.id, '  ', OWNER),
    ).rejects.toMatchObject({
      response: { code: 'REASON_REQUIRED' },
    });
    const back = await t.service.reject(
      'r-A',
      po.id,
      'Ask for the trade price',
      OWNER,
    );
    expect(back).toMatchObject({ status: 'draft' });
    expect(back.approval).toMatchObject({
      rejectedBy: 'u-own',
      rejectionNote: 'Ask for the trade price',
      requestedAt: null,
    });
    const again = await t.service.markSent('r-A', po.id, MGR);
    expect(again.status).toBe('pending_approval');
    expect(again.approval.rejectionNote).toBeNull();
  });

  it('a PO waiting for approval can be cancelled', async () => {
    const t = setup({ threshold: 100 });
    const { purchaseOrder: po } = await t.service.create(
      'r-A',
      { supplierId: 's-mh', status: 'sent', items: grid({ 'v-m': 1 }) },
      MGR,
    );
    await expect(t.service.cancel('r-A', po.id, MGR)).resolves.toMatchObject({
      status: 'cancelled',
    });
  });
});
