// Purchase returns / debit notes (RX-06) through the service with a
// hand-built prisma/tx mock: what happens in the one transaction and in what
// order (bill → bill lines → receipt lines → items locked, then the debit
// note number, the return, the returned counters, stock out, the accounting
// outbox row), what is refused before a number is taken (so the series has
// no gaps), idempotent retries, roles, tenant scoping, preview writes nothing.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
const order: string[] = [];
jest.mock('src/modules/inventory', () => ({
  StockAvailabilityService: class {},
  loadInventoryFlags: jest.fn(async () => ({
    enabled: true,
    settings: { lowPortionThreshold: 5 },
  })),
  lockItemsForRevaluation: jest.fn(
    async (_tx: unknown, businessId: string, ids: string[]) => {
      order.push(`items:${businessId}:${[...ids].sort().join(',')}`);
      return new Map(
        ids.map((id) => [
          id,
          {
            stockBase: new (jest.requireActual(
              '@prisma/client',
            ).Prisma.Decimal)(25),
            avgCostBase: new (jest.requireActual(
              '@prisma/client',
            ).Prisma.Decimal)(944),
            trackStock: true,
          },
        ]),
      );
    },
  ),
  postPurchaseReturns: jest.fn(async () => {
    order.push('stock-out');
    return [];
  }),
}));
jest.mock('src/modules/tax', () => ({
  issueGstNoteNumberInTx: jest.fn(
    async (_tx: unknown, _b: string, kind: string) => {
      order.push(`number:${kind}`);
      return { number: 'INV2627/D000001', financialYear: '2026-27' };
    },
  ),
}));
jest.mock('src/lib/accounting', () => ({
  enqueueAccounting: jest.fn(async () => {
    order.push('outbox');
  }),
}));

import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { enqueueAccounting } from 'src/lib/accounting';
import { postPurchaseReturns } from 'src/modules/inventory';
import { issueGstNoteNumberInTx } from 'src/modules/tax';
import { PurchaseReturnService } from './purchase-return.service';

const D = (v: string | number) => new Prisma.Decimal(v);
const MGR = { userId: 'u-mgr', name: 'Meera', role: USER_ROLES.MANAGER };
const STAFF = { userId: 'u-st', name: 'Asha', role: USER_ROLES.STAFF };
const ACCT = { userId: 'u-ac', name: 'Anil', role: USER_ROLES.ACCOUNTANT };

function sqlText(a: unknown): string {
  if (Array.isArray(a)) return a.join('?');
  const s = a as { sql?: string; strings?: string[] };
  return s.sql ?? s.strings?.join('?') ?? '';
}

function billLine(over: Record<string, unknown> = {}) {
  return {
    id: 'bl-m',
    billId: 'bill-1',
    kind: 'goods',
    receiptId: 'r1',
    receiptLineId: 'rl-m',
    inventoryItemId: 'kurta-m',
    description: 'Kurta M',
    hsnCode: '6205',
    unit: 'piece',
    qty: D(20),
    matchedQty: D(20),
    unitPrice: D(910),
    grnUnitCost: D(900),
    taxableValue: D('18200.00'),
    gstRate: D(5),
    cgstAmount: D('455.00'),
    sgstAmount: D('455.00'),
    igstAmount: D(0),
    itcEligible: true,
    revaluedAmount: D('200.00'),
    returnedStockQty: D(0),
    returnedDamagedQty: D(0),
    returnedTaxable: D(0),
    returnedCgst: D(0),
    returnedSgst: D(0),
    returnedIgst: D(0),
    returnedRevalued: D(0),
    receipt: { number: 1 },
    receiptLine: {
      qty: D(20),
      qtyBase: D(20),
      unitCostBase: D('930.000000'),
      damagedQty: D(0),
      returnedDamagedQty: D(0),
    },
    ...over,
  };
}

function setup(
  opts: {
    billStatus?: string;
    billSupplier?: string;
    prior?: { id: string; requestHash: string } | null;
    lines?: ReturnType<typeof billLine>[];
  } = {},
) {
  order.length = 0;
  const executed: string[] = [];
  let created: Record<string, unknown> | null = null;
  const lines = opts.lines ?? [billLine()];
  const tx = {
    business: {
      findUnique: jest.fn(async () => ({
        timezone: 'Asia/Kolkata',
        settings: {
          tax: { regime: 'gst_india', regionCode: '27', defaultTaxRate: 5 },
        },
      })),
    },
    supplier: {
      findFirst: jest.fn(
        async ({ where }: { where: { id: string; businessId: string } }) =>
          where.id === 's1' && where.businessId === 'b1'
            ? {
                id: 's1',
                name: 'Pune Textiles',
                stateCode: '27',
                taxId: '27AAPFU0939F1ZV',
              }
            : null,
      ),
    },
    purchaseBill: {
      findFirst: jest.fn(
        async ({ where }: { where: { id: string; businessId: string } }) =>
          where.id === 'bill-1' && where.businessId === 'b1'
            ? {
                id: 'bill-1',
                number: 1,
                status: opts.billStatus ?? 'posted',
                supplierId: opts.billSupplier ?? 's1',
                supplierInvoiceNo: 'PT/118',
                supplierInvoiceDate: new Date('2026-10-20T00:00:00Z'),
                supplierGstin: '27AAPFU0939F1ZV',
                supplierStateCode: '27',
                placeOfSupply: '27',
                supplyType: 'intra',
              }
            : null,
      ),
    },
    purchaseBillLine: {
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: { businessId: string; id?: { in: string[] } };
        }) =>
          lines.filter(
            (l) => where.businessId === 'b1' && !!where.id?.in.includes(l.id),
          ),
      ),
    },
    inventoryItem: {
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: { businessId: string; id: { in: string[] } };
        }) =>
          where.businessId === 'b1'
            ? where.id.in.map((id) => ({
                id,
                name: 'Kurta L',
                displayUnit: 'piece',
                baseUnit: 'pc',
                stockBase: D(10),
                avgCostBase: D(918),
                trackStock: true,
              }))
            : [],
      ),
    },
    purchaseReturn: {
      findFirst: jest.fn(
        async ({ where }: { where: Record<string, unknown> }) => {
          if ('idempotencyKey' in where) return opts.prior ?? null;
          return created ? returnRow(created) : null;
        },
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created = data;
        order.push('return');
        return { id: 'ret-1' };
      }),
    },
    purchaseReturnLine: {
      createMany: jest.fn(async () => ({ count: 1 })),
    },
    auditLog: { create: jest.fn(async () => ({})) },
    $queryRaw: jest.fn(async (q: unknown) => {
      const t = sqlText(q);
      if (t.includes('"purchase_bills"')) order.push('lock:bill');
      else if (t.includes('"purchase_bill_lines"'))
        order.push('lock:bill-lines');
      else if (t.includes('"purchase_receipt_lines"'))
        order.push('lock:receipt-lines');
      return [];
    }),
    $executeRaw: jest.fn(async (q: unknown) => {
      executed.push(sqlText(q));
      order.push('counters');
      return 1;
    }),
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(async (fn: unknown) =>
      typeof fn === 'function' ? (fn as (t: typeof tx) => unknown)(tx) : fn,
    ),
  };
  const availability = { recompute: jest.fn(async () => []) };
  const events = { emit: jest.fn() };
  const service = new PurchaseReturnService(
    prisma as never,
    availability as never,
    events as never,
    { render: jest.fn(async () => Buffer.from('%PDF')) } as never,
  );
  return {
    service,
    tx,
    prisma,
    executed,
    availability,
    created: () => created,
  };
}

function returnRow(data: Record<string, unknown>) {
  return {
    id: 'ret-1',
    ...data,
    debitNoteDate: data.debitNoteDate,
    againstInvoiceDate: data.againstInvoiceDate ?? null,
    createdAt: new Date('2026-10-26T06:00:00Z'),
    supplier: { id: 's1', name: 'Pune Textiles' },
    bill: data.billId ? { id: 'bill-1', number: 1 } : null,
    lines: [],
  };
}

const billDto = (over: Record<string, unknown> = {}) => ({
  supplierId: 's1',
  billId: 'bill-1',
  reasonCode: 'defective' as const,
  lines: [{ billLineId: 'bl-m', quantity: 3 }],
  ...over,
});

beforeEach(() => jest.clearAllMocks());

describe('PurchaseReturnService.create against a bill', () => {
  it('locks in order, numbers last, writes everything in one transaction', async () => {
    const s = setup();
    const res = await s.service.create('b1', billDto(), MGR);
    expect(s.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(order).toEqual([
      'lock:bill',
      'lock:bill-lines',
      'lock:receipt-lines',
      'items:b1:kurta-m',
      'number:debit_note',
      'return',
      'counters',
      'stock-out',
      'outbox',
    ]);
    const data = s.created()!;
    expect(data).toMatchObject({
      businessId: 'b1',
      kind: 'bill',
      billId: 'bill-1',
      debitNoteNumber: 'INV2627/D000001',
      debitNoteFinancialYear: '2026-27',
      supplyType: 'intra',
      againstInvoiceNo: 'PT/118',
      taxableAmount: '2730.00',
      cgstAmount: '68.25',
      sgstAmount: '68.25',
      totalAmount: '2866.50',
      itcReversalCgst: '68.25',
      itcReversalSgst: '68.25',
      stockValue: '2820.00',
      revaluationReversed: '30.00',
      varianceAccountAmount: '-90.00',
      createdByName: 'Meera',
    });
    // The bill line's counters, scoped to the business.
    expect(s.executed[0]).toContain(
      '"returned_stock_qty" = "returned_stock_qty" +',
    );
    expect(s.executed[0]).toContain('"business_id" =');
    expect(postPurchaseReturns).toHaveBeenCalledWith(expect.anything(), 'b1', [
      expect.objectContaining({
        inventoryItemId: 'kurta-m',
        qtyBase: D('3.000'),
        value: D('2820.00'),
        reference: 'INV2627/D000001',
      }),
    ]);
    expect(enqueueAccounting).toHaveBeenCalledWith(expect.anything(), {
      businessId: 'b1',
      docType: 'debit_note',
      docId: 'ret-1',
    });
    expect(s.tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          resource: 'purchase_return',
          details: expect.objectContaining({
            debitNoteNumber: 'INV2627/D000001',
          }),
        }),
      }),
    );
    expect(s.availability.recompute).toHaveBeenCalled();
    expect(res.purchaseReturn.debitNoteNumber).toBe('INV2627/D000001');
  });

  it('a damaged line moves no stock and bumps the receipt line’s returned damaged qty', async () => {
    const s = setup({
      lines: [
        billLine({
          qty: D(7),
          matchedQty: D(6),
          unitPrice: D(900),
          taxableValue: D('6300.00'),
          cgstAmount: D('157.50'),
          sgstAmount: D('157.50'),
          revaluedAmount: D(0),
          receiptLine: {
            qty: D(6),
            qtyBase: D(6),
            unitCostBase: D('930.000000'),
            damagedQty: D(1),
            returnedDamagedQty: D(0),
          },
        }),
      ],
    });
    await s.service.create(
      'b1',
      billDto({
        lines: [{ billLineId: 'bl-m', source: 'damaged', quantity: 1 }],
      }),
      MGR,
    );
    expect(
      s.executed.some((q) => q.includes('UPDATE "purchase_receipt_lines"')),
    ).toBe(true);
    expect(postPurchaseReturns).toHaveBeenCalledWith(
      expect.anything(),
      'b1',
      [],
    );
    expect(s.created()).toMatchObject({
      stockValue: '0.00',
      varianceAccountAmount: '900.00',
    });
  });

  it('refusals happen before a number is taken (no gap in the series)', async () => {
    for (const [o, code] of [
      [{ billStatus: 'held' }, 'PURCHASE_RETURN_BILL_INVALID'],
      [{ billStatus: 'cancelled' }, 'PURCHASE_RETURN_BILL_INVALID'],
      [{ billSupplier: 's2' }, 'PURCHASE_RETURN_BILL_INVALID'],
      [
        { lines: [billLine({ returnedStockQty: D(20) })] },
        'PURCHASE_RETURN_QTY_EXCEEDED',
      ],
    ] as const) {
      const s = setup(o as never);
      await expect(
        s.service.create('b1', billDto(), MGR),
      ).rejects.toMatchObject({
        response: { code },
      });
      expect(issueGstNoteNumberInTx).not.toHaveBeenCalled();
      expect(s.tx.purchaseReturn.create).not.toHaveBeenCalled();
    }
  });

  it('another business’s bill or supplier is invisible', async () => {
    const s = setup();
    await expect(s.service.create('b2', billDto(), MGR)).rejects.toMatchObject({
      response: { code: 'SUPPLIER_INVALID' },
    });
    expect(s.tx.supplier.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's1', businessId: 'b2' } }),
    );
  });

  it('idempotent replay returns the first; the same key with another body is 409', async () => {
    const first = setup();
    await first.service.create('b1', billDto({ idempotencyKey: 'k1' }), MGR);
    const hash = first.created()!.requestHash as string;
    const again = setup({ prior: { id: 'ret-1', requestHash: hash } });
    again.tx.purchaseReturn.findFirst.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        'idempotencyKey' in where
          ? { id: 'ret-1', requestHash: hash }
          : returnRow(first.created()!),
    );
    const res = await again.service.create(
      'b1',
      billDto({ idempotencyKey: 'k1' }),
      MGR,
    );
    expect(res.idempotentReplay).toBe(true);
    expect(again.prisma.$transaction).not.toHaveBeenCalled();
    const other = setup({ prior: { id: 'ret-1', requestHash: 'other' } });
    await expect(
      other.service.create('b1', billDto({ idempotencyKey: 'k1' }), MGR),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  });

  it('STAFF and ACCOUNTANT can’t enter a return', async () => {
    for (const actor of [STAFF, ACCT]) {
      const s = setup();
      await expect(
        s.service.create('b1', billDto(), actor),
      ).rejects.toMatchObject({
        response: { code: 'ROLE_REQUIRED' },
      });
    }
  });

  it('`other` needs a note', async () => {
    const s = setup();
    await expect(
      s.service.create('b1', billDto({ reasonCode: 'other' }), MGR),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_RETURN_REASON_REQUIRED' },
    });
  });
});

describe('PurchaseReturnService without a bill', () => {
  it('needs a note; goes out at the moving average with no GST', async () => {
    const s = setup();
    const dto = {
      supplierId: 's1',
      reasonCode: 'defective' as const,
      lines: [{ inventoryItemId: 'kurta-l', quantity: 1 }],
    };
    await expect(s.service.create('b1', dto, MGR)).rejects.toMatchObject({
      response: { code: 'PURCHASE_RETURN_REASON_REQUIRED' },
    });
    await s.service.create('b1', { ...dto, note: 'Torn seam' }, MGR);
    expect(s.created()).toMatchObject({
      kind: 'stock',
      billId: null,
      supplyType: null,
      supplierGstin: '27AAPFU0939F1ZV',
      taxableAmount: '944.00',
      cgstAmount: '0.00',
      totalAmount: '944.00',
      note: 'Torn seam',
    });
  });
});

describe('PurchaseReturnService.preview and returnable', () => {
  it('preview computes without locking or writing', async () => {
    const s = setup();
    const p = await s.service.preview('b1', billDto(), MGR);
    expect(p).toMatchObject({ totalAmount: '2866.50', supplyType: 'intra' });
    expect(s.tx.$queryRaw).not.toHaveBeenCalled();
    expect(s.tx.purchaseReturn.create).not.toHaveBeenCalled();
    expect(issueGstNoteNumberInTx).not.toHaveBeenCalled();
  });

  it('preview prices before the note is written (QA INV-5); create still needs it', async () => {
    const s = setup();
    const p = await s.service.preview(
      'b1',
      billDto({ reasonCode: 'other' }),
      MGR,
    );
    expect(p).toMatchObject({ totalAmount: '2866.50' });
    await expect(
      s.service.create('b1', billDto({ reasonCode: 'other' }), MGR),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_RETURN_REASON_REQUIRED' },
    });
  });

  it('returnable is scoped to posted bills of the business', async () => {
    const s = setup();
    s.tx.purchaseBillLine.findMany.mockResolvedValueOnce([
      {
        ...billLine({ returnedStockQty: D(3) }),
        bill: {
          id: 'bill-1',
          number: 1,
          supplierInvoiceNo: 'PT/118',
          supplierInvoiceDate: new Date('2026-10-20T00:00:00Z'),
          supplyType: 'intra',
          supplier: { id: 's1', name: 'Pune Textiles' },
        },
      },
    ] as never);
    const r = await s.service.returnable('b1', { billId: 'bill-1' });
    expect(s.tx.purchaseBillLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          businessId: 'b1',
          bill: { businessId: 'b1', status: 'posted' },
        }),
      }),
    );
    expect(r.bills[0]).toMatchObject({ billNumber: 'PB-0001' });
    expect(r.bills[0].lines[0]).toMatchObject({
      returnableStock: '17.000',
      returnableDamaged: '0.000',
      grnNumber: 'GRN-0001',
    });
  });
});

describe('PurchaseReturnService review follow-ups', () => {
  it('goods this supplier billed can’t go back without the bill', async () => {
    const s = setup();
    s.tx.purchaseBillLine.findMany.mockResolvedValueOnce([
      {
        inventoryItemId: 'kurta-l',
        matchedQty: D(10),
        returnedStockQty: D(0),
        bill: { id: 'bill-1', number: 1 },
      },
    ] as never);
    await expect(
      s.service.create(
        'b1',
        {
          supplierId: 's1',
          reasonCode: 'defective',
          note: 'Torn',
          lines: [{ inventoryItemId: 'kurta-l', quantity: 1 }],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'PURCHASE_RETURN_LINE_INVALID',
        details: { reason: 'billed', billNumber: 'PB-0001' },
      },
    });
    expect(s.tx.purchaseBillLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          businessId: 'b1',
          bill: { businessId: 'b1', supplierId: 's1', status: 'posted' },
        }),
      }),
    );
    expect(issueGstNoteNumberInTx).not.toHaveBeenCalled();
  });

  it('a same-key retry that lost the race on the counters replays the winner', async () => {
    const first = setup();
    await first.service.create('b1', billDto({ idempotencyKey: 'k1' }), MGR);
    const row = returnRow(first.created()!);
    const hash = first.created()!.requestHash as string;
    // The second request saw no prior, then (after the first committed)
    // found nothing left to return.
    const s = setup({ lines: [billLine({ returnedStockQty: D(20) })] });
    let calls = 0;
    s.tx.purchaseReturn.findFirst.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        'idempotencyKey' in where
          ? calls++ === 0
            ? null
            : { id: 'ret-1', requestHash: hash }
          : row,
    );
    const res = await s.service.create(
      'b1',
      billDto({ idempotencyKey: 'k1' }),
      MGR,
    );
    expect(res.idempotentReplay).toBe(true);
    expect(res.purchaseReturn.debitNoteNumber).toBe('INV2627/D000001');
  });
});
