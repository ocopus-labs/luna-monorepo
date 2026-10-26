import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// Purchasing on the money path (inventory-brief §5.7, §9.3 C, D14):
// receiving tolerance (BE-INV-14), cost learning (BE-INV-15), receipts and
// idempotency (BE-INV-01), cross-tenant ids (BE-INV-02), conditional
// transitions (BE-INV-16), auto-reorder (BE-INV-17), suppliers on POs
// (BE-INV-18) and per-business numbers (BE-INV-31).
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));

import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { PurchaseOrderService } from './purchase-order.service';
import { SupplierService } from './supplier.service';
import { createFakePoDb } from '../../../test/helpers/fake-po-db';

// Pricing v3 P4: the guest plan gates read the cached access state; these
// fixtures have no subscription tables, so every feature is granted here.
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
import { loadGuestFeatureState } from 'src/lib/billing/guest-feature';
import { grantedGuestAccess } from 'src/lib/billing/guest-feature.testing';

const MGR = { userId: 'u-mgr', name: 'Meera', role: USER_ROLES.MANAGER };
const STAFF = { userId: 'u-staff', name: 'Asha', role: USER_ROLES.STAFF };

function setup(
  opts: {
    status?: string;
    settings?: Record<string, unknown>;
    trackStock?: boolean;
    twoLines?: boolean;
    cans?: boolean;
    pos?: boolean;
  } = {},
) {
  const db = createFakePoDb({
    items: [
      {
        id: 'paneer',
        businessId: 'r-A',
        name: 'Paneer',
        stockBase: '0',
        avgCostBase: '0.38',
        displayUnit: 'kg',
        baseUnit: 'g',
        trackStock: opts.trackStock ?? true,
      },
      {
        id: 'onion',
        businessId: 'r-A',
        name: 'Onion',
        stockBase: '0',
        avgCostBase: '0.04',
        displayUnit: 'kg',
        baseUnit: 'g',
      },
      {
        id: 'coke',
        businessId: 'r-A',
        name: 'Coke can',
        stockBase: '0',
        avgCostBase: '28',
        displayUnit: 'piece',
        baseUnit: 'pc',
      },
      {
        id: 'flour',
        businessId: 'r-A',
        name: 'Flour',
        stockBase: '0',
        avgCostBase: '0.04',
        displayUnit: 'kg',
        baseUnit: 'g',
        units: [{ name: 'Bag', factorBase: '25000' }],
      },
      {
        id: 'saffron',
        businessId: 'r-A',
        name: 'Saffron',
        stockBase: '0',
        avgCostBase: '0.0425',
        displayUnit: 'g',
        baseUnit: 'g',
      },
      {
        id: 'rice',
        businessId: 'r-A',
        name: 'Rice',
        stockBase: '0',
        avgCostBase: '0.03',
        displayUnit: 'kg',
        baseUnit: 'g',
        units: [{ name: 'Sack', factorBase: '3000' }],
      },
      {
        id: 'eggs',
        businessId: 'r-A',
        name: 'Eggs',
        stockBase: '20',
        avgCostBase: '6',
        displayUnit: 'Tray',
        baseUnit: 'pc',
        units: [{ name: 'Tray', factorBase: '30' }],
      },
      {
        id: 'foreign',
        businessId: 'r-B',
        stockBase: '9000',
        avgCostBase: '0.5',
      },
    ],
    restaurants: [
      {
        id: 'r-A',
        enabledFeatures: ['inventory'],
        settings: opts.settings ? { inventory: opts.settings } : {},
      },
    ],
    suppliers: [
      { id: 's-1', businessId: 'r-A', name: 'Fresh Farms' },
      { id: 's-old', businessId: 'r-A', name: 'Gone', status: 'inactive' },
      { id: 's-B', businessId: 'r-B', name: 'Theirs' },
    ],
    pos:
      opts.pos === false
        ? []
        : [
            {
              id: 'po-1',
              businessId: 'r-A',
              status: opts.status ?? 'sent',
              supplierId: 's-1',
              lines: [
                opts.cans
                  ? {
                      id: 'poi-1',
                      inventoryItemId: 'coke',
                      quantity: '24',
                      unitPrice: '28',
                      unit: 'piece',
                      factorBase: '1',
                    }
                  : {
                      id: 'poi-1',
                      inventoryItemId: 'paneer',
                      quantity: '10',
                      unitPrice: '380',
                      unit: 'kg',
                      factorBase: '1000',
                    },
                ...(opts.twoLines
                  ? [
                      {
                        id: 'poi-2',
                        inventoryItemId: 'onion',
                        quantity: '20',
                        unitPrice: '40',
                        unit: 'kg',
                        factorBase: '1000',
                      },
                    ]
                  : []),
              ],
            },
          ],
  });
  const availability = { recompute: jest.fn().mockResolvedValue([]) };
  const events = { emit: jest.fn() };
  const service = new PurchaseOrderService(
    db.client,
    availability as never,
    events as never,
    new SupplierService(db.client),
  );
  return { db, service, availability };
}

const line = (
  qty: number,
  extra: Record<string, unknown> = {},
  id = 'poi-1',
) => ({ purchaseOrderItemId: id, receivedQuantity: qty, ...extra });

describe('PurchaseOrderService.receiveItems: tolerance (BE-INV-14, §9.3 C)', () => {
  it('9.85 kg of 10 kg at ₹380/kg: within, line closes, PO received, +9,850 g, ₹3,743.00', async () => {
    const t = setup();
    const res = await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [line(9.85)], idempotencyKey: 'k1' },
      MGR,
    );
    expect(t.db.stockOf('paneer')).toBe('9850.000');
    expect(t.db.avgOf('paneer')).toBe('0.380000');
    expect(t.db.ledger).toHaveLength(1);
    expect(t.db.ledger[0]).toMatchObject({
      kind: 'receive',
      qtyBase: '9850.000',
      value: '3743.00',
      sourceType: 'po_receipt_line',
      withinTolerance: true,
    });
    expect(t.db.receiptLines[0]).toMatchObject({
      verdict: 'within',
      value: '3743.00',
      variancePct: '-1.50',
      qtyBase: '9850.000',
    });
    expect(t.db.line('poi-1').closedAt).toBeInstanceOf(Date);
    expect(t.db.po('po-1').status).toBe('received');
    expect(res.receipt?.lines[0]).toMatchObject({
      verdict: 'within',
      value: '3743.00',
    });
    expect(res.purchaseOrder.lines[0]).toMatchObject({
      closed: true,
      receivedBase: '9850.000',
      variancePct: '-1.50',
    });
  });

  it('9.70 kg stays open (partly received); 0.25 kg more closes it at 9.95 kg', async () => {
    const t = setup();
    await t.service.receiveItems('r-A', 'po-1', { items: [line(9.7)] }, MGR);
    expect(t.db.receiptLines[0].verdict).toBe('short_open');
    expect(t.db.line('poi-1').closedAt).toBeNull();
    expect(t.db.po('po-1').status).toBe('partially_received');

    await t.service.receiveItems('r-A', 'po-1', { items: [line(0.25)] }, MGR);
    expect(t.db.receiptLines[1]).toMatchObject({
      verdict: 'within',
      receivedTotalBase: '9950.000',
    });
    expect(t.db.po('po-1').status).toBe('received');
    expect(t.db.stockOf('paneer')).toBe('9950.000');
    expect(t.db.line('poi-1').receivedQuantity.toFixed(3)).toBe('9.950');
  });

  it('9.70 kg closed short with a reason: short_closed, PO received', async () => {
    const t = setup();
    await t.service.receiveItems(
      'r-A',
      'po-1',
      {
        items: [line(9.7, { closeShort: true, reasonCode: 'supplier_short' })],
      },
      MGR,
    );
    expect(t.db.receiptLines[0]).toMatchObject({
      verdict: 'short_closed',
      reasonCode: 'supplier_short',
    });
    expect(t.db.line('poi-1')).toMatchObject({
      closedShort: true,
      closeReason: 'supplier_short',
    });
    expect(t.db.po('po-1').status).toBe('received');
    expect(t.db.stockOf('paneer')).toBe('9700.000');
  });

  it('closing short needs a reason; nothing moves', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [line(9.7, { closeShort: true })] },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'RECEIVE_REASON_REQUIRED' } });
    expect(t.db.ledger).toHaveLength(0);
    expect(t.db.line('poi-1').receivedBase.toFixed(3)).toBe('0.000');
  });

  it('STAFF may not close a line short (403)', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        {
          items: [
            line(9.7, { closeShort: true, reasonCode: 'supplier_short' }),
          ],
        },
        STAFF,
      ),
    ).rejects.toMatchObject({ response: { code: 'STOCK_ACTION_NOT_ALLOWED' } });
    expect(t.db.ledger).toHaveLength(0);
  });

  it('STAFF receives a sent PO at the PO price', async () => {
    const t = setup();
    const res = await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [line(10)] },
      STAFF,
    );
    expect(t.db.stockOf('paneer')).toBe('10000.000');
    // Costs left out of the STAFF view (D19).
    expect(res.purchaseOrder.totalAmount).toBeNull();
    expect(res.receipt?.lines[0].value).toBeNull();
  });

  it('qty 0 without closing short is a 422 RECEIVE_LINE_INVALID', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems('r-A', 'po-1', { items: [line(0)] }, MGR),
    ).rejects.toMatchObject({ response: { code: 'RECEIVE_LINE_INVALID' } });
  });

  it('10.40 kg (+4 %) needs a reason; with pack_size it is accepted', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems('r-A', 'po-1', { items: [line(10.4)] }, MGR),
    ).rejects.toMatchObject({
      response: {
        code: 'RECEIVE_REASON_REQUIRED',
        details: { verdict: 'over' },
      },
    });
    expect(t.db.ledger).toHaveLength(0);

    await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [line(10.4, { reasonCode: 'pack_size' })] },
      MGR,
    );
    expect(t.db.stockOf('paneer')).toBe('10400.000');
    expect(t.db.receiptLines.at(-1)).toMatchObject({
      verdict: 'over',
      variancePct: '4.00',
      value: '3952.00',
    });
    expect(t.db.po('po-1').status).toBe('received');
  });

  it('a short-reason code is not an over reason', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [line(10.4, { reasonCode: 'supplier_short' })] },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'RECEIVE_REASON_REQUIRED' } });
  });

  it('`other` needs a note', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [line(10.4, { reasonCode: 'other' })] },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'RECEIVE_REASON_REQUIRED', details: { field: 'note' } },
    });
    await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [line(10.4, { reasonCode: 'other', note: 'Two extra packs' })] },
      MGR,
    );
    expect(t.db.stockOf('paneer')).toBe('10400.000');
  });

  it('11.20 kg (+12 %) is refused: RECEIVE_OVER_TOLERANCE, nothing written', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [line(11.2, { reasonCode: 'pack_size' })] },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'RECEIVE_OVER_TOLERANCE',
        details: {
          purchaseOrderItemId: 'poi-1',
          variancePct: '12.00',
          maxPct: '10.00',
        },
      },
    });
    expect(t.db.ledger).toHaveLength(0);
    expect(t.db.line('poi-1').receivedBase.toFixed(3)).toBe('0.000');
    expect(t.db.po('po-1').status).toBe('sent');
  });

  it('enforcement off: 9.85 kg stays open; 15 kg with a reason is accepted', async () => {
    const t = setup({ settings: { receivingToleranceEnforced: false } });
    await t.service.receiveItems('r-A', 'po-1', { items: [line(9.85)] }, MGR);
    expect(t.db.receiptLines[0].verdict).toBe('short_open');
    expect(t.db.po('po-1').status).toBe('partially_received');

    const u = setup({ settings: { receivingToleranceEnforced: false } });
    await u.service.receiveItems(
      'r-A',
      'po-1',
      { items: [line(15, { reasonCode: 'supplier_extra' })] },
      MGR,
    );
    expect(u.db.stockOf('paneer')).toBe('15000.000');
    expect(u.db.po('po-1').status).toBe('received');
  });

  it('count items are exact: 23 of 24 cans stays open', async () => {
    const t = setup({ cans: true });
    await t.service.receiveItems('r-A', 'po-1', { items: [line(23)] }, MGR);
    expect(t.db.receiptLines[0].verdict).toBe('short_open');
    expect(t.db.po('po-1').status).toBe('partially_received');
    expect(t.db.stockOf('coke')).toBe('23.000');
  });
});

describe('PurchaseOrderService.receiveItems: cost (BE-INV-15)', () => {
  it('a manager’s actual ₹400/kg: billed ₹3,940.00 for 9.85 kg, average learns ₹0.400000/g', async () => {
    const t = setup();
    await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [line(9.85, { unitCost: 400 })] },
      MGR,
    );
    expect(t.db.avgOf('paneer')).toBe('0.400000');
    expect(t.db.receiptLines[0]).toMatchObject({
      unitCost: '400.0000',
      unitCostBase: '0.400000',
      value: '3940.00',
    });
    expect(t.db.ledger[0].value).toBe('3940.00');
  });

  it('STAFF can’t enter a cost (403)', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [line(9.85, { unitCost: 400 })] },
        STAFF,
      ),
    ).rejects.toMatchObject({ response: { code: 'STOCK_ACTION_NOT_ALLOWED' } });
    expect(t.db.ledger).toHaveLength(0);
  });
});

describe('PurchaseOrderService.receiveItems: integrity (BE-INV-01)', () => {
  it('a closed line received again is a 409 RECEIVE_LINE_CLOSED', async () => {
    const t = setup({ twoLines: true });
    await t.service.receiveItems('r-A', 'po-1', { items: [line(10)] }, MGR);
    expect(t.db.po('po-1').status).toBe('partially_received');
    await expect(
      t.service.receiveItems('r-A', 'po-1', { items: [line(1)] }, MGR),
    ).rejects.toMatchObject({ response: { code: 'RECEIVE_LINE_CLOSED' } });
    expect(t.db.stockOf('paneer')).toBe('10000.000');
  });

  it('a draft can’t be received: 409 PO_NOT_RECEIVABLE', async () => {
    const t = setup({ status: 'draft' });
    await expect(
      t.service.receiveItems('r-A', 'po-1', { items: [line(10)] }, MGR),
    ).rejects.toMatchObject({ response: { code: 'PO_NOT_RECEIVABLE' } });
    expect(t.db.ledger).toHaveLength(0);
  });

  it('a received PO can’t be received again (status re-checked under the lock)', async () => {
    const t = setup();
    await t.service.receiveItems('r-A', 'po-1', { items: [line(10)] }, MGR);
    await expect(
      t.service.receiveItems('r-A', 'po-1', { items: [line(10)] }, MGR),
    ).rejects.toMatchObject({ response: { code: 'PO_NOT_RECEIVABLE' } });
    expect(t.db.stockOf('paneer')).toBe('10000.000');
  });

  it('the same line twice is a 422 RECEIVE_DUPLICATE_LINE', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems('r-A', 'po-1', { items: [line(5), line(5)] }, MGR),
    ).rejects.toMatchObject({ response: { code: 'RECEIVE_DUPLICATE_LINE' } });
    expect(t.db.ledger).toHaveLength(0);
  });

  it('a line not on the PO is a 422 RECEIVE_LINE_INVALID', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [line(1, {}, 'poi-x')] },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'RECEIVE_LINE_INVALID' } });
  });

  it('a retry with the same key and body replays: no second stock', async () => {
    const t = setup();
    const body = { items: [line(4)], idempotencyKey: 'rcv-1' };
    const first = await t.service.receiveItems('r-A', 'po-1', body, MGR);
    const again = await t.service.receiveItems('r-A', 'po-1', body, MGR);
    expect(first.idempotentReplay).toBeUndefined();
    expect(again.idempotentReplay).toBe(true);
    expect(again.receipt?.id).toBe(first.receipt?.id);
    expect(t.db.stockOf('paneer')).toBe('4000.000');
    expect(t.db.ledger).toHaveLength(1);
    expect(t.db.receipts).toHaveLength(1);
  });

  it('the same key with another body is a 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const t = setup();
    await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [line(4)], idempotencyKey: 'rcv-1' },
      MGR,
    );
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [line(5)], idempotencyKey: 'rcv-1' },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    expect(t.db.stockOf('paneer')).toBe('4000.000');
  });

  it('a status write that lost the race is a 409 PO_STATUS_CHANGED', async () => {
    const t = setup();
    t.db.client.purchaseOrder.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 0 });
    await expect(
      t.service.receiveItems('r-A', 'po-1', { items: [line(1)] }, MGR),
    ).rejects.toMatchObject({ response: { code: 'PO_STATUS_CHANGED' } });
  });

  it('an untracked item: the line and receipt are written, no ledger row', async () => {
    const t = setup({ trackStock: false });
    await t.service.receiveItems('r-A', 'po-1', { items: [line(10)] }, MGR);
    expect(t.db.ledger).toHaveLength(0);
    expect(t.db.line('poi-1').receivedBase.toFixed(3)).toBe('10000.000');
    expect(t.db.receiptLines).toHaveLength(1);
    expect(t.db.po('po-1').status).toBe('received');
    expect(t.availability.recompute).toHaveBeenCalled();
  });

  it('another tenant’s PO is not found', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems('r-B', 'po-1', { items: [line(1)] }, MGR),
    ).rejects.toThrow(/not found/i);
    expect(t.db.ledger).toHaveLength(0);
  });
});

describe('PurchaseOrderService.create (BE-INV-02, -18, -31, INV-FR-22/23)', () => {
  const base = {
    supplierId: 's-1',
    orderDate: '2026-10-09',
    items: [{ inventoryItemId: 'paneer', quantity: 10, unitPrice: 380 }],
  };

  it("another tenant's item is a 422 INVENTORY_ITEM_INVALID naming the index; nothing written", async () => {
    const t = setup({ pos: false });
    await expect(
      t.service.create(
        'r-A',
        {
          ...base,
          items: [
            { inventoryItemId: 'paneer', quantity: 1, unitPrice: 380 },
            { inventoryItemId: 'foreign', quantity: 1, unitPrice: 1 },
          ],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'INVENTORY_ITEM_INVALID', details: { index: 1 } },
    });
    expect(t.db.pos).toHaveLength(0);
  });

  it('the same item twice is a 422', async () => {
    const t = setup({ pos: false });
    await expect(
      t.service.create(
        'r-A',
        {
          ...base,
          items: [
            { inventoryItemId: 'paneer', quantity: 1, unitPrice: 380 },
            { inventoryItemId: 'paneer', quantity: 2, unitPrice: 380 },
          ],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'INVENTORY_ITEM_INVALID',
        details: { index: 1, reason: 'duplicate' },
      },
    });
  });

  it('4 Bags (25 kg) at ₹950: 100,000 g ordered, total ₹3,800.00, PO-0001', async () => {
    const t = setup({ pos: false });
    const { purchaseOrder } = await t.service.create(
      'r-A',
      {
        ...base,
        items: [
          {
            inventoryItemId: 'flour',
            quantity: 4,
            unit: 'bag',
            unitPrice: 950,
          },
        ],
      },
      MGR,
    );
    expect(purchaseOrder).toMatchObject({
      number: 1,
      orderNumber: 'PO-0001',
      status: 'draft',
      totalAmount: '3800.00',
      orderDate: '2026-10-09',
      supplier: { id: 's-1', name: 'Fresh Farms' },
    });
    expect(purchaseOrder.lines[0]).toMatchObject({
      unit: 'Bag',
      factorBase: '25000.000000',
      quantity: '4.000',
      qtyBase: '100000.000',
      unitPrice: '950.0000',
      lineTotal: '3800.00',
    });
    expect(t.db.lines[0].businessId).toBe('r-A');
  });

  it('a unit outside the item’s family is a 422 UNIT_INCOMPATIBLE', async () => {
    const t = setup({ pos: false });
    await expect(
      t.service.create(
        'r-A',
        {
          ...base,
          items: [{ inventoryItemId: 'paneer', quantity: 1, unit: 'ml' }],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'UNIT_INCOMPATIBLE',
        details: { index: 0, field: 'unit' },
      },
    });
  });

  it('no price: the average cost per unit (₹0.38/g → ₹380.0000/kg, 4 dp per unit); totals are the server’s', async () => {
    const t = setup({ pos: false });
    const { purchaseOrder } = await t.service.create(
      'r-A',
      { ...base, items: [{ inventoryItemId: 'paneer', quantity: 0.1 }] },
      MGR,
    );
    expect(purchaseOrder.lines[0].unitPrice).toBe('380.0000');
    expect(purchaseOrder.totalAmount).toBe('38.00');
  });

  it('numbers are per business: max + 1', async () => {
    const t = setup();
    const { purchaseOrder } = await t.service.create('r-A', base, MGR);
    expect(purchaseOrder.number).toBe(2);
    expect(purchaseOrder.orderNumber).toBe('PO-0002');
  });

  it('save & send without a supplier is a 422 PO_SUPPLIER_REQUIRED', async () => {
    const t = setup({ pos: false });
    await expect(
      t.service.create(
        'r-A',
        { ...base, supplierId: undefined, status: 'sent' },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'PO_SUPPLIER_REQUIRED' } });
    expect(t.db.pos).toHaveLength(0);
  });

  it('save & send with a supplier is one call: status sent, sentAt stamped', async () => {
    const t = setup({ pos: false });
    const { purchaseOrder } = await t.service.create(
      'r-A',
      { ...base, status: 'sent' },
      MGR,
    );
    expect(purchaseOrder.status).toBe('sent');
    expect(purchaseOrder.sentAt).not.toBeNull();
    expect(t.db.pos).toHaveLength(1);
  });

  it.each([
    ['archived', 's-old'],
    ['another tenant’s', 's-B'],
    ['unknown', 's-nope'],
  ])('an %s supplier is a 400 SUPPLIER_INVALID', async (_l, supplierId) => {
    const t = setup({ pos: false });
    await expect(
      t.service.create('r-A', { ...base, supplierId }, MGR),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
    expect(t.db.pos).toHaveLength(0);
  });

  it('expected before the order date is a 422 PO_DATES_INVALID', async () => {
    const t = setup({ pos: false });
    await expect(
      t.service.create(
        'r-A',
        { ...base, orderDate: '2026-10-10', expectedDate: '2026-10-09' },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'PO_DATES_INVALID',
        details: { field: 'expectedDate' },
      },
    });
  });

  it('a malformed date is a 422 PO_DATES_INVALID', async () => {
    const t = setup({ pos: false });
    await expect(
      t.service.create('r-A', { ...base, orderDate: '2026-02-30' }, MGR),
    ).rejects.toMatchObject({ response: { code: 'PO_DATES_INVALID' } });
  });

  it('a retry with the same key returns the first PO; another body is a 409', async () => {
    const t = setup({ pos: false });
    const body = { ...base, idempotencyKey: 'po-key-1' };
    const first = await t.service.create('r-A', body, MGR);
    const again = await t.service.create('r-A', body, MGR);
    expect(again.idempotentReplay).toBe(true);
    expect(again.purchaseOrder.id).toBe(first.purchaseOrder.id);
    expect(t.db.pos).toHaveLength(1);
    await expect(
      t.service.create(
        'r-A',
        {
          ...body,
          items: [{ inventoryItemId: 'paneer', quantity: 11, unitPrice: 380 }],
        },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    expect(t.db.pos).toHaveLength(1);
  });
});

describe('PurchaseOrderService.markSent (INV-FR-26, BE-INV-16)', () => {
  it('a draft without a supplier needs one: 422 PO_SUPPLIER_REQUIRED', async () => {
    const t = setup({ status: 'draft' });
    t.db.po('po-1').supplierId = null;
    await expect(t.service.markSent('r-A', 'po-1', MGR)).rejects.toMatchObject({
      response: { code: 'PO_SUPPLIER_REQUIRED' },
    });
    expect(t.db.po('po-1').status).toBe('draft');
  });

  it('naming the supplier on send: sent, supplier set, stamped', async () => {
    const t = setup({ status: 'draft' });
    t.db.po('po-1').supplierId = null;
    const po = await t.service.markSent('r-A', 'po-1', MGR, 's-1');
    expect(po.status).toBe('sent');
    expect(po.supplier?.id).toBe('s-1');
    expect(t.db.po('po-1').sentBy).toBe('u-mgr');
  });

  it('an archived supplier can’t be sent to', async () => {
    const t = setup({ status: 'draft' });
    await expect(
      t.service.markSent('r-A', 'po-1', MGR, 's-old'),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
  });

  it('a non-draft is a 409 PO_STATUS_CHANGED', async () => {
    const t = setup({ status: 'sent' });
    await expect(t.service.markSent('r-A', 'po-1', MGR)).rejects.toMatchObject({
      response: { code: 'PO_STATUS_CHANGED' },
    });
  });
});

describe('PurchaseOrderService.cancel (INV-FR-28, BE-INV-16)', () => {
  it('a received PO can’t be cancelled: 409 PO_STATUS_CHANGED', async () => {
    const t = setup();
    await t.service.receiveItems('r-A', 'po-1', { items: [line(10)] }, MGR);
    await expect(t.service.cancel('r-A', 'po-1', MGR)).rejects.toMatchObject({
      response: { code: 'PO_STATUS_CHANGED' },
    });
    expect(t.db.po('po-1').status).toBe('received');
  });

  it('a partly received PO cancels; received stock stays', async () => {
    const t = setup();
    await t.service.receiveItems('r-A', 'po-1', { items: [line(4)] }, MGR);
    const po = await t.service.cancel('r-A', 'po-1', MGR);
    expect(po.status).toBe('cancelled');
    expect(po.cancelledAt).not.toBeNull();
    expect(t.db.stockOf('paneer')).toBe('4000.000');
    expect(t.db.ledger).toHaveLength(1);
  });

  it('a receive after the cancel won is refused', async () => {
    const t = setup();
    await t.service.cancel('r-A', 'po-1', MGR);
    await expect(
      t.service.receiveItems('r-A', 'po-1', { items: [line(10)] }, MGR),
    ).rejects.toMatchObject({ response: { code: 'PO_NOT_RECEIVABLE' } });
    expect(t.db.ledger).toHaveLength(0);
  });
});

describe('PurchaseOrderService.checkAutoReorder (BE-INV-17)', () => {
  const rule = (
    id: string,
    itemId: string,
    stockBase: string,
    supplier: { id: string; status: string } | null,
  ) => ({
    id,
    businessId: 'r-A',
    inventoryItemId: itemId,
    reorderPoint: '2',
    reorderQuantity: '5',
    enabled: true,
    supplierId: supplier?.id ?? null,
    inventoryItem: {
      id: itemId,
      businessId: 'r-A',
      stockBase,
      displayUnit: 'kg',
      baseUnit: 'g',
      isActive: true,
    },
    supplier,
  });

  it('filters to enabled rules on active, tracked items of active businesses with inventory on', async () => {
    const t = setup({ pos: false });
    await t.service.checkAutoReorder();
    expect(t.db.client.autoReorderRule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          enabled: true,
          source: 'supplier',
          mode: 'fixed',
          inventoryItem: { isActive: true, trackStock: true },
          business: {
            status: 'active',
            enabledFeatures: { has: 'inventory' },
          },
        },
      }),
    );
  });

  it('pricing v3 §3.11: rules of a business without inventory-automation stay saved but never run', async () => {
    jest
      .mocked(loadGuestFeatureState)
      .mockResolvedValueOnce(
        grantedGuestAccess({ tier: 'GROWTH', enabledFeatures: ['inventory'] }),
      );
    const t = setup();
    t.db.client.autoReorderRule.findMany = jest
      .fn()
      .mockResolvedValue([
        rule('r2', 'onion', '0', { id: 's-1', status: 'active' }),
      ]);
    const out = await t.service.checkAutoReorder();
    expect(out).toEqual({ created: 0, skipped: 1 });
    expect(t.db.pos.filter((p) => p.source === 'auto_reorder')).toHaveLength(0);
    expect(jest.mocked(loadGuestFeatureState)).toHaveBeenCalledWith(
      null,
      expect.anything(),
      'r-A',
    );
  });

  it('pricing v3 §3.11: saving a rule (REST or assistant) needs inventory-automation', async () => {
    jest
      .mocked(loadGuestFeatureState)
      .mockResolvedValueOnce(
        grantedGuestAccess({ tier: 'GROWTH', enabledFeatures: ['inventory'] }),
      );
    const t = setup();
    await expect(
      t.service.upsertAutoReorderRule(
        'r-A',
        { inventoryItemId: 'onion', reorderPoint: 2, reorderQuantity: 5 },
        { userId: 'u-1' } as never,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'FEATURE_NOT_IN_PLAN',
        feature: 'inventory-automation',
      },
    });
  });

  it('RX-47: the old rule route refuses a point above the max level (422, not a CHECK 500)', async () => {
    const t = setup();
    t.db.client.autoReorderRule.findFirst = jest
      .fn()
      .mockResolvedValue({ maxLevel: '10', source: 'supplier' });
    await expect(
      t.service.upsertAutoReorderRule(
        'r-A',
        { inventoryItemId: 'onion', reorderPoint: 12, reorderQuantity: 5 },
        { userId: 'u-1' } as never,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'REPLENISH_RULE_INVALID',
        details: { field: 'reorderPoint' },
      },
    });
  });

  it('RX-47: the old rule route gives no supplier to a warehouse rule', async () => {
    const t = setup();
    t.db.client.autoReorderRule.findFirst = jest
      .fn()
      .mockResolvedValue({ maxLevel: null, source: 'warehouse' });
    await expect(
      t.service.upsertAutoReorderRule(
        'r-A',
        {
          inventoryItemId: 'onion',
          reorderPoint: 2,
          reorderQuantity: 5,
          supplierId: 's-1',
        },
        { userId: 'u-1' } as never,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'REPLENISH_RULE_INVALID',
        details: { field: 'supplierId' },
      },
    });
  });

  it('drafts per supplier with source auto_reorder; skips items on an open PO; inactive supplier → none', async () => {
    const t = setup();
    // po-1 (sent) has paneer; make it partly received: still open.
    t.db.po('po-1').status = 'partially_received';
    t.db.client.autoReorderRule.findMany = jest.fn().mockResolvedValue([
      rule('r1', 'paneer', '1000', { id: 's-1', status: 'active' }),
      rule('r2', 'onion', '0', { id: 's-1', status: 'active' }),
      rule('r3', 'flour', '500', { id: 's-old', status: 'inactive' }),
      // Above the point (3 kg > 2 kg): nothing.
      rule('r4', 'coke', '3000', null),
    ]);
    const out = await t.service.checkAutoReorder();
    expect(out).toEqual({ created: 2, skipped: 1 });
    const drafts = t.db.pos.filter((p) => p.source === 'auto_reorder');
    expect(drafts).toHaveLength(2);
    expect(drafts.map((d) => d.status)).toEqual(['draft', 'draft']);
    const withSupplier = drafts.find((d) => d.supplierId === 's-1')!;
    const without = drafts.find((d) => d.supplierId === null)!;
    expect(withSupplier).toBeDefined();
    expect(without).toBeDefined();
    // Onion at ₹0.04/g → ₹40.00/kg × 5 kg.
    expect(withSupplier.totalAmount.toFixed(2)).toBe('200.00');
    // Flour at ₹0.04/g → ₹40.00/kg × 5 kg.
    expect(without.totalAmount.toFixed(2)).toBe('200.00');
    expect(drafts.map((d) => d.number).sort()).toEqual([2, 3]);
    expect(drafts.map((d) => d.orderNumber).sort()).toEqual([
      'PO-0002',
      'PO-0003',
    ]);
    const onionLine = t.db.lines.find(
      (l) => l.purchaseOrderId === withSupplier.id,
    )!;
    expect(onionLine).toMatchObject({ inventoryItemId: 'onion', unit: 'kg' });
    expect(onionLine.qtyBase.toFixed(3)).toBe('5000.000');
    expect(t.db.pos.some((p) => p.supplierId === 'auto-reorder')).toBe(false);
  });

  it('RX-03: an item on a PO waiting for approval is on an open PO (no second draft)', async () => {
    const t = setup({ status: 'pending_approval' });
    t.db.client.autoReorderRule.findMany = jest
      .fn()
      .mockResolvedValue([
        rule('r1', 'paneer', '1000', { id: 's-1', status: 'active' }),
      ]);
    const out = await t.service.checkAutoReorder();
    expect(out).toEqual({ created: 0, skipped: 1 });
    expect(t.db.pos.filter((p) => p.source === 'auto_reorder')).toHaveLength(0);
  });

  it('RX-47: a max level orders up to it from today’s stock (at least the reorder quantity)', async () => {
    const t = setup({ pos: false });
    // 0.5 kg on hand, max 12 kg → 11.5 kg; reorder quantity 5 kg is the floor.
    const r = {
      ...rule('r1', 'onion', '500', { id: 's-1', status: 'active' }),
      maxLevel: '12',
    };
    t.db.client.autoReorderRule.findMany = jest.fn().mockResolvedValue([r]);
    const out = await t.service.checkAutoReorder();
    expect(out).toEqual({ created: 1, skipped: 0 });
    const line = t.db.lines.find((l) => l.inventoryItemId === 'onion')!;
    expect(line.qtyBase.toFixed(3)).toBe('11500.000');
  });

  it('RX-47: autoReorderQty keeps the reorder quantity as the minimum and rounds up', () => {
    const q = (stock: string, max: string | null) =>
      PurchaseOrderService.autoReorderQty(
        new Prisma.Decimal(stock),
        new Prisma.Decimal(1000),
        '5',
        max,
      ).toFixed(3);
    expect(q('1500', null)).toBe('5.000');
    expect(q('1500', '4')).toBe('5.000');
    expect(q('1999.5', '12')).toBe('10.001');
  });

  it('RX-47: autoReorderQty orders whole packs for pieces', () => {
    // 7 pc on hand, max 5 boxes of 12 → 4.42 boxes → 5 whole boxes.
    const q = PurchaseOrderService.autoReorderQty(
      new Prisma.Decimal(7),
      new Prisma.Decimal(12),
      '1',
      '5',
      true,
    );
    expect(q.toFixed(3)).toBe('5.000');
  });

  it('a rule whose item belongs to another tenant is ignored', async () => {
    const t = setup({ pos: false });
    const r = rule('r1', 'foreign', '0', null);
    r.inventoryItem.businessId = 'r-B';
    t.db.client.autoReorderRule.findMany = jest.fn().mockResolvedValue([r]);
    const out = await t.service.checkAutoReorder();
    expect(out).toEqual({ created: 0, skipped: 0 });
    expect(t.db.pos).toHaveLength(0);
  });
});

describe('PurchaseOrderService reads', () => {
  it('STAFF see no prices on the list; managers see totals and received value', async () => {
    const t = setup();
    await t.service.receiveItems('r-A', 'po-1', { items: [line(9.85)] }, MGR);
    const staff = await t.service.findAll('r-A', {}, false);
    expect(staff.orders[0].totalAmount).toBeNull();
    expect(staff.orders[0].lines[0].unitPrice).toBeNull();
    const mgr = await t.service.findAll('r-A', {}, true);
    expect(mgr.orders[0].receivedValue).toBe('3743.00');
    expect(mgr.orders[0].closedLineCount).toBe(1);
  });

  it('another tenant’s PO is not found', async () => {
    const t = setup();
    await expect(t.service.findById('r-B', 'po-1')).rejects.toThrow(
      /not found/i,
    );
  });
});

describe('PurchaseOrderService.update (draft edit)', () => {
  it('replaces the lines and recomputes the total from server prices', async () => {
    const t = setup({ status: 'draft' });
    const po = await t.service.update(
      'r-A',
      'po-1',
      {
        items: [
          { inventoryItemId: 'onion', quantity: 5, unit: 'kg', unitPrice: 40 },
          { inventoryItemId: 'paneer', quantity: 2, unit: 'kg' },
        ],
      },
      MGR,
    );
    // 5 × ₹40.00 + 2 × ₹380.00 (paneer's average per kg).
    expect(po.totalAmount).toBe('960.00');
    expect(po.lines.map((l) => l.inventoryItemId)).toEqual(['onion', 'paneer']);
    expect(t.db.lines.filter((l) => l.purchaseOrderId === 'po-1')).toHaveLength(
      2,
    );
    expect(t.db.lines.some((l) => l.id === 'poi-1')).toBe(false);
  });

  it('a non-draft is a 409 PO_STATUS_CHANGED', async () => {
    const t = setup({ status: 'sent' });
    await expect(
      t.service.update('r-A', 'po-1', { notes: 'x' }, MGR),
    ).rejects.toMatchObject({
      response: { code: 'PO_STATUS_CHANGED' },
    });
  });

  it('a conditional write that lost the race is a 409', async () => {
    const t = setup({ status: 'draft' });
    t.db.client.purchaseOrder.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 0 });
    await expect(
      t.service.update('r-A', 'po-1', { notes: 'x' }, MGR),
    ).rejects.toMatchObject({
      response: { code: 'PO_STATUS_CHANGED' },
    });
  });

  it("another tenant's item is a 422 INVENTORY_ITEM_INVALID", async () => {
    const t = setup({ status: 'draft' });
    await expect(
      t.service.update(
        'r-A',
        'po-1',
        { items: [{ inventoryItemId: 'foreign', quantity: 1 }] },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'INVENTORY_ITEM_INVALID' } });
    expect(t.db.line('poi-1')).toBeDefined();
  });

  it('an archived supplier is a 400 SUPPLIER_INVALID', async () => {
    const t = setup({ status: 'draft' });
    await expect(
      t.service.update('r-A', 'po-1', { supplierId: 's-old' }, MGR),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'SUPPLIER_INVALID' },
    });
  });

  it('expected before the order date is a 422 PO_DATES_INVALID', async () => {
    const t = setup({ status: 'draft' });
    await expect(
      t.service.update(
        'r-A',
        'po-1',
        { orderDate: '2026-10-09', expectedDate: '2026-10-01' },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'PO_DATES_INVALID' } });
  });
});

describe('PurchaseOrderService: price precision and traceability (review fixes)', () => {
  it('a per-gram line at ₹0.0425/g: 5,000 g totals ₹212.50 and receives at 0.042500 into the average', async () => {
    const t = setup({ pos: false });
    const { purchaseOrder } = await t.service.create(
      'r-A',
      {
        supplierId: 's-1',
        status: 'sent',
        items: [
          {
            inventoryItemId: 'saffron',
            quantity: 5000,
            unit: 'g',
            unitPrice: 0.0425,
          },
        ],
      },
      MGR,
    );
    expect(purchaseOrder.totalAmount).toBe('212.50');
    expect(purchaseOrder.lines[0].unitPrice).toBe('0.0425');
    await t.service.receiveItems(
      'r-A',
      purchaseOrder.id,
      { items: [line(5000, {}, purchaseOrder.lines[0].id)] },
      MGR,
    );
    expect(t.db.avgOf('saffron')).toBe('0.042500');
    expect(t.db.receiptLines[0]).toMatchObject({
      unitCost: '0.0425',
      value: '212.50',
    });
  });

  it('the ledger row of a receive points at its receipt line', async () => {
    const t = setup();
    await t.service.receiveItems('r-A', 'po-1', { items: [line(9.85)] }, MGR);
    expect(t.db.ledger[0]).toMatchObject({ sourceType: 'po_receipt_line' });
    expect(t.db.ledger[0].sourceId).toBe(t.db.receiptLines[0].id);
  });

  it('1,000 sacks of 3 kg at ₹100: the receipt bills ₹1,00,000.00; the ledger values per gram at 0.033333 (₹99,999.00), a per-row rounding difference', async () => {
    const t = setup({ pos: false });
    const { purchaseOrder } = await t.service.create(
      'r-A',
      {
        supplierId: 's-1',
        status: 'sent',
        items: [
          {
            inventoryItemId: 'rice',
            quantity: 1000,
            unit: 'Sack',
            unitPrice: 100,
          },
        ],
      },
      MGR,
    );
    await t.service.receiveItems(
      'r-A',
      purchaseOrder.id,
      { items: [line(1000, {}, purchaseOrder.lines[0].id)] },
      MGR,
    );
    expect(t.db.receiptLines[0]).toMatchObject({
      value: '100000.00',
      unitCostBase: '0.033333',
    });
    expect(t.db.ledger[0]).toMatchObject({
      qtyBase: '3000000.000',
      value: '99999.00',
    });
  });
});

describe('PurchaseOrderService.create: number race (review fix L1)', () => {
  const unique = () => Object.assign(new Error('unique'), { code: 'P2002' });
  const body = {
    supplierId: 's-1',
    items: [{ inventoryItemId: 'paneer', quantity: 1, unitPrice: 380 }],
  };

  it('a create that lost the race for a number retries and lands on the next one', async () => {
    const t = setup();
    const real = t.db.client.purchaseOrder.create.getMockImplementation()!;
    t.db.client.purchaseOrder.create = jest
      .fn()
      .mockImplementationOnce(async () => {
        throw unique();
      })
      .mockImplementation(real);
    const { purchaseOrder } = await t.service.create('r-A', body, MGR);
    expect(purchaseOrder.orderNumber).toBe('PO-0002');
    expect(t.db.client.purchaseOrder.create).toHaveBeenCalledTimes(2);
  });

  it('retries are bounded: a fourth failure is a 409', async () => {
    const t = setup();
    t.db.client.purchaseOrder.create = jest.fn(async () => {
      throw unique();
    });
    await expect(t.service.create('r-A', body, MGR)).rejects.toMatchObject({
      status: 409,
    });
    expect(t.db.client.purchaseOrder.create).toHaveBeenCalledTimes(4);
  });
});

describe('PurchaseOrderService.checkAutoReorder: units and closed lines (review fixes M3, L8)', () => {
  const ruleFor = (
    itemId: string,
    stockBase: string,
    displayUnit: string,
    baseUnit: string,
    units: { name: string; factorBase: string }[] = [],
  ) => ({
    id: `rule-${itemId}`,
    businessId: 'r-A',
    inventoryItemId: itemId,
    reorderPoint: '5',
    reorderQuantity: '2',
    enabled: true,
    supplierId: 's-1',
    inventoryItem: {
      id: itemId,
      businessId: 'r-A',
      stockBase,
      displayUnit,
      baseUnit,
      isActive: true,
      units,
    },
    supplier: { id: 's-1', status: 'active' },
  });

  it('a custom display unit: 20 eggs is under 5 trays (150 pc), so it reorders 2 trays', async () => {
    const t = setup({ pos: false });
    t.db.client.autoReorderRule.findMany = jest
      .fn()
      .mockResolvedValue([
        ruleFor('eggs', '20', 'Tray', 'pc', [
          { name: 'Tray', factorBase: '30' },
        ]),
      ]);
    expect(await t.service.checkAutoReorder()).toEqual({
      created: 1,
      skipped: 0,
    });
    const l = t.db.lines.find((x) => x.inventoryItemId === 'eggs')!;
    expect(l).toMatchObject({ unit: 'Tray' });
    expect(l.qtyBase.toFixed(3)).toBe('60.000');
  });

  it('an unknown display unit is skipped, not read as factor 1', async () => {
    const t = setup({ pos: false });
    t.db.client.autoReorderRule.findMany = jest
      .fn()
      .mockResolvedValue([ruleFor('eggs', '0', 'Crate', 'pc')]);
    expect(await t.service.checkAutoReorder()).toEqual({
      created: 0,
      skipped: 0,
    });
  });

  it('a closed-short line on a partly received PO is not on order', async () => {
    const t = setup();
    t.db.po('po-1').status = 'partially_received';
    Object.assign(t.db.line('poi-1'), {
      closedAt: new Date(),
      closedShort: true,
    });
    t.db.client.autoReorderRule.findMany = jest
      .fn()
      .mockResolvedValue([ruleFor('paneer', '1000', 'kg', 'g')]);
    expect(await t.service.checkAutoReorder()).toEqual({
      created: 1,
      skipped: 0,
    });
  });
});
