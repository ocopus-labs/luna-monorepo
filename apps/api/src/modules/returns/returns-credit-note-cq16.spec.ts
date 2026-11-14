import { ReturnsService } from './returns.service';

// CQ-16 (V-18): the credit note shows the bill's customer (name, last four
// digits) and each line's HSN/SAC as invoiced.

const BIZ = 'biz-1';

const row = {
  id: 'r-1',
  businessId: BIZ,
  orderId: 'o-1',
  settlement: 'exchange_credit',
  currency: 'INR',
  taxableValue: 2399.14,
  taxValue: 119.96,
  totalValue: 2519.1,
  refundIds: ['rf-1', 'rf-2'],
  creditAmount: 2519.1,
  creditBalance: 2519.1,
  creditExpiresAt: null,
  reason: null,
  createdBy: 'mgr-1',
  createdAt: new Date('2026-11-14T10:00:00Z'),
  lines: [
    {
      id: 'rl-1',
      orderLineId: 'line-shirt',
      menuItemId: 'm-1',
      name: 'Formal shirt',
      quantity: 1,
      lineQuantity: 1,
      taxRate: 5,
      taxableValue: 1237.14,
      taxValue: 61.86,
      totalValue: 1299,
      restock: true,
    },
    {
      id: 'rl-2',
      orderLineId: 'line-kurta',
      menuItemId: 'm-2',
      name: 'Linen kurta',
      quantity: 1,
      lineQuantity: 1,
      taxRate: 5,
      taxableValue: 1162,
      taxValue: 58.1,
      totalValue: 1220.1,
      restock: true,
    },
  ],
};

function serviceWith(order: Record<string, unknown>) {
  const prisma = {
    salesReturn: {
      findFirst: jest.fn(() => Promise.resolve(row)),
    },
    order: {
      findMany: jest.fn(({ where }: any) => {
        expect(where).toEqual({ businessId: BIZ, id: { in: ['o-1'] } });
        return Promise.resolve([{ id: 'o-1', ...order }]);
      }),
    },
    refund: {
      findMany: jest.fn(() =>
        Promise.resolve([
          {
            id: 'rf-1',
            paymentId: 'p-1',
            amount: 2000,
            method: 'exchange_credit',
            creditNoteNumber: 'INV2627/C000001',
            creditNoteFinancialYear: '2026-27',
          },
          {
            id: 'rf-2',
            paymentId: 'p-2',
            amount: 519.1,
            method: 'exchange_credit',
            creditNoteNumber: 'INV2627/C000001',
            creditNoteFinancialYear: '2026-27',
          },
        ]),
      ),
    },
  };
  return new ReturnsService(prisma as never, {} as never);
}

describe('credit note content (CQ-16)', () => {
  it('carries the customer (name + last four) and each line HSN, own code first', async () => {
    const service = serviceWith({
      orderNumber: 'ORD-9',
      invoiceNumber: 'INV2627/000009',
      customerInfo: {
        name: 'Vikram Mehta',
        phone: 'v1:k1:x',
        phoneLast4: '4410',
      },
      pricing: {
        taxBreakdown: {
          items: [
            { itemId: 'line-shirt', taxCode: '6205' },
            { itemId: 'line-kurta' },
          ],
        },
      },
      business: { type: 'retail' },
    });
    const r = await service.getReturn(BIZ, 'r-1');
    expect(r.customer).toEqual({ name: 'Vikram Mehta', phoneLast4: '4410' });
    expect(r.invoiceNumber).toBe('INV2627/000009');
    expect(r.lines.map((l) => [l.name, l.hsn])).toEqual([
      ['Formal shirt', '6205'],
      // No code of its own and retail has no default: none (as the invoice).
      ['Linen kurta', undefined],
    ]);
    expect(JSON.stringify(r)).not.toContain('v1:k1');
    // V-18: one credit note, two refund rows (one per original tender).
    expect(r.refunds).toHaveLength(2);
    expect(new Set(r.refunds.map((x) => x.creditNoteNumber)).size).toBe(1);
  });

  it('no customer on a walk-in bill', async () => {
    const service = serviceWith({
      orderNumber: 'ORD-9',
      invoiceNumber: null,
      customerInfo: {},
      pricing: {},
      business: { type: 'retail' },
    });
    const r = await service.getReturn(BIZ, 'r-1');
    expect(r.customer).toBeUndefined();
  });
});
