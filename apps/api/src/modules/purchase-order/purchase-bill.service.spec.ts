// Purchase bills (RX-05) through the service with a hand-built prisma/tx
// mock: what posts in the same transaction (revaluation, billed quantities,
// the accounting outbox row), what holds, duplicate supplier invoices per FY,
// idempotent retries, roles, release and cancel, the register CSV.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { PurchaseBillService } from './purchase-bill.service';

const D = (v: string | number) => new Prisma.Decimal(v);
const MGR = { userId: 'u-mgr', name: 'Meera', role: USER_ROLES.MANAGER };
const OWNER = {
  userId: 'u-own',
  name: 'Omkar',
  role: USER_ROLES.RESTAURANT_OWNER,
};
const STAFF = { userId: 'u-st', name: 'Asha', role: USER_ROLES.STAFF };
const ACCT = { userId: 'u-ac', name: 'Anil', role: USER_ROLES.ACCOUNTANT };

const GSTIN = '27AAPFU0939F1ZV';

function sqlText(a: unknown): string {
  if (Array.isArray(a)) return a.join('?');
  const s = a as { sql?: string; strings?: string[] };
  return s.sql ?? s.strings?.join('?') ?? '';
}

function receiptLine(over: Record<string, unknown> = {}) {
  return {
    id: 'rl1',
    receiptId: 'r1',
    inventoryItemId: 'kurta-m',
    qty: D(20),
    qtyBase: D(20),
    unitCost: D(900),
    unit: null,
    description: 'Kurta M',
    billedQty: D(0),
    inventoryItem: { name: 'Kurta M', displayUnit: 'piece' },
    purchaseOrderItem: {
      unitPrice: D(900),
      unit: 'piece',
      description: 'Kurta M',
      gstRate: D(5),
      hsnCode: '6205',
    },
    receipt: { id: 'r1', number: 1, supplierId: 's1', costOverrideBy: null },
    ...over,
  };
}

function setup(
  opts: {
    lines?: ReturnType<typeof receiptLine>[];
    duplicate?: { id: string; number: number } | null;
    stockBase?: number;
    prior?: { id: string; requestHash: string } | null;
    billStatus?: string;
    invoiceDate?: string;
  } = {},
) {
  const calls: string[] = [];
  const executed: string[] = [];
  const rl = opts.lines ?? [receiptLine()];
  let created: Record<string, unknown> | null = null;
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
                taxId: GSTIN,
                creditDays: 30,
              }
            : null,
      ),
    },
    purchaseReceiptLine: {
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: { businessId: string; id: { in: string[] } };
        }) =>
          rl.filter(
            (l) => where.businessId === 'b1' && where.id.in.includes(l.id),
          ),
      ),
    },
    purchaseReceipt: {
      findMany: jest.fn(async () => [
        {
          id: 'r1',
          number: 1,
          supplierId: 's1',
          freightAmount: D(0),
          otherCharges: D(0),
          chargesBillId: null,
        },
      ]),
    },
    purchaseBill: {
      findFirst: jest.fn(
        async ({ where }: { where: Record<string, unknown> }) => {
          if ('idempotencyKey' in where) return opts.prior ?? null;
          if ('supplierInvoiceKey' in where) return opts.duplicate ?? null;
          return created
            ? {
                ...billRow(created),
                id: 'bill-1',
              }
            : null;
        },
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created = data;
        return { id: 'bill-1' };
      }),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
    purchaseBillLine: {
      createMany: jest.fn(async () => ({ count: 1 })),
      findMany: jest.fn(async () => [
        {
          id: 'pl1',
          kind: 'goods',
          inventoryItemId: 'kurta-m',
          receiptId: 'r1',
          receiptLineId: 'rl1',
          qty: D(20),
          qtyBase: D(20),
          matchedQty: D(20),
          matchedQtyBase: D(20),
          itcEligible: true,
          unitPrice: D(950),
          taxableValue: D(19000),
          varianceAmount: D(1000),
        },
      ]),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    accountingOutbox: { createMany: jest.fn(async () => ({ count: 1 })) },
    auditLog: { create: jest.fn(async () => ({})) },
    $queryRaw: jest.fn(async (a: unknown) => {
      const t = sqlText(a);
      calls.push(t);
      if (t.includes('coalesce(max("number")')) return [{ next: 1 }];
      if (t.includes('FROM "purchase_bills"') && t.includes('FOR UPDATE'))
        return [
          {
            id: 'bill-1',
            status: opts.billStatus ?? 'held',
            number: 1,
            variance_amount: D(1000),
            supplier_invoice_date: new Date(
              `${opts.invoiceDate ?? '2026-10-20'}T00:00:00Z`,
            ),
            cgst_amount: D(500),
            sgst_amount: D(500),
            igst_amount: D(0),
          },
        ];
      if (t.includes('"track_stock"'))
        return [
          {
            id: 'kurta-m',
            stock_base: D(opts.stockBase ?? 20),
            avg_cost_base: D(900),
            track_stock: true,
          },
        ];
      if (t.includes('UPDATE "inventory_items"'))
        return [{ stock_base: D(opts.stockBase ?? 20), avg_cost_base: D(910) }];
      return [];
    }),
    $executeRaw: jest.fn(async (a: unknown) => {
      executed.push(sqlText(a));
      return 1;
    }),
    stockTransaction: { create: jest.fn(async () => ({ id: 'st1' })) },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(async (arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (t: typeof tx) => unknown)(tx)
        : Promise.all(arg as unknown[]),
    ),
  };
  function billRow(data: Record<string, unknown>) {
    return {
      ...data,
      supplier: { id: 's1', name: 'Pune Textiles' },
      createdAt: new Date(),
      lines: [],
      returns: [],
      postedAt: data.postedAt ?? null,
      cancelledAt: null,
      releasedBy: null,
    };
  }
  const service = new PurchaseBillService(prisma as never);
  return { service, tx, prisma, calls, executed, created: () => created };
}

const BODY = {
  supplierId: 's1',
  supplierInvoiceNo: 'PT/118',
  supplierInvoiceDate: '2026-10-20',
  lines: [
    {
      kind: 'goods' as const,
      receiptLineId: 'rl1',
      quantity: 20,
      unitPrice: 910,
    },
  ],
};

describe('PurchaseBillService.create', () => {
  it('a matched bill posts in one transaction: revaluation, billed qty, outbox row', async () => {
    const s = setup();
    await s.service.create('b1', BODY, MGR);
    const bill = s.created()!;
    expect(bill).toMatchObject({
      status: 'posted',
      matchStatus: 'matched',
      taxableAmount: '18200.00',
      cgstAmount: '455.00',
      sgstAmount: '455.00',
      totalAmount: '19110.00',
      itcCgst: '455.00',
      grnValue: '18000.00',
      varianceAmount: '200.00',
      revaluedAmount: '200.00',
      varianceAccountAmount: '0.00',
      financialYear: '2026-27',
      supplierInvoiceKey: 'PT/118',
      creditDays: 30,
      supplierGstin: GSTIN,
      supplyType: 'intra',
    });
    expect((bill.dueDate as Date).toISOString().slice(0, 10)).toBe(
      '2026-11-19',
    );
    expect(s.tx.accountingOutbox.createMany).toHaveBeenCalledWith({
      data: [
        {
          businessId: 'b1',
          docType: 'purchase_bill',
          docId: 'bill-1',
          version: 1,
        },
      ],
      skipDuplicates: true,
    });
    expect(
      s.executed.some((t) => t.includes('"billed_qty" = "billed_qty" +')),
    ).toBe(true);
    expect(s.calls.some((t) => t.includes('UPDATE "inventory_items"'))).toBe(
      true,
    );
    expect(s.tx.stockTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'revalue',
          value: '200.00',
          sourceType: 'purchase_bill_line',
        }),
      }),
    );
    // Receipts and receipt lines locked before the bill is written.
    expect(
      s.calls.some(
        (t) =>
          t.includes('FROM "purchase_receipt_lines"') &&
          t.includes('FOR UPDATE'),
      ),
    ).toBe(true);
    expect(s.executed[0]).toContain('pg_advisory_xact_lock');
  });

  it('a bill out of tolerance is held: nothing revalued, no outbox row, quantities reserved', async () => {
    const s = setup();
    await s.service.create(
      'b1',
      { ...BODY, lines: [{ ...BODY.lines[0], unitPrice: 950 }] },
      MGR,
    );
    expect(s.created()).toMatchObject({
      status: 'held',
      matchStatus: 'mismatch',
      revaluedAmount: '0.00',
      postedAt: null,
    });
    expect(s.tx.accountingOutbox.createMany).not.toHaveBeenCalled();
    expect(s.tx.stockTransaction.create).not.toHaveBeenCalled();
    expect(
      s.executed.some((t) => t.includes('"billed_qty" = "billed_qty" +')),
    ).toBe(true);
  });

  it('refuses a supplier invoice number already on a bill this financial year', async () => {
    const s = setup({ duplicate: { id: 'bill-0', number: 7 } });
    await expect(s.service.create('b1', BODY, MGR)).rejects.toMatchObject({
      response: {
        code: 'PURCHASE_BILL_DUPLICATE_INVOICE',
        details: { billNumber: 'PB-0007', financialYear: '2026-27' },
      },
    });
    expect(s.tx.purchaseBill.create).not.toHaveBeenCalled();
    // Compared trimmed, upper-cased, without spaces.
    const where = s.tx.purchaseBill.findFirst.mock.calls
      .map((c) => c[0].where)
      .find((w: Record<string, unknown>) => 'supplierInvoiceKey' in w);
    expect(where).toMatchObject({
      businessId: 'b1',
      supplierId: 's1',
      financialYear: '2026-27',
      status: { not: 'cancelled' },
    });
  });

  it('a race past the check hits the partial unique index and is still a 409', async () => {
    const s = setup();
    let n = 0;
    s.tx.purchaseBill.findFirst.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        'supplierInvoiceKey' in where && n++ > 0
          ? { id: 'bill-0', number: 3 }
          : null,
    );
    s.tx.purchaseBill.create.mockRejectedValueOnce(
      Object.assign(new Error('unique'), { code: 'P2002' }),
    );
    await expect(s.service.create('b1', BODY, MGR)).rejects.toMatchObject({
      response: { code: 'PURCHASE_BILL_DUPLICATE_INVOICE' },
    });
  });

  it('a retry with the same key returns the first bill; another body under it is 409', async () => {
    const s = setup();
    await s.service.create('b1', { ...BODY, idempotencyKey: 'k1' }, MGR);
    const hash = s.created()!.requestHash as string;
    const replay = setup({ prior: { id: 'bill-1', requestHash: hash } });
    replay.tx.purchaseBill.findFirst.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        'idempotencyKey' in where
          ? { id: 'bill-1', requestHash: hash }
          : 'supplierInvoiceKey' in where
            ? null
            : {
                ...s.created()!,
                id: 'bill-1',
                supplier: { id: 's1', name: 'Pune Textiles' },
                createdAt: new Date(),
                lines: [],
                returns: [],
                releasedBy: null,
                postedAt: null,
                cancelledAt: null,
              },
    );
    const r = await replay.service.create(
      'b1',
      { ...BODY, idempotencyKey: 'k1' },
      MGR,
    );
    expect(r.idempotentReplay).toBe(true);
    expect(replay.tx.purchaseBill.create).not.toHaveBeenCalled();
    await expect(
      replay.service.create(
        'b1',
        { ...BODY, supplierInvoiceNo: 'PT/119', idempotencyKey: 'k1' },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  });

  it('another supplier’s receipt line, or another business’s supplier, is refused', async () => {
    const s = setup({
      lines: [
        receiptLine({
          receipt: {
            id: 'r1',
            number: 1,
            supplierId: 's2',
            costOverrideBy: null,
          },
        }),
      ],
    });
    await expect(s.service.create('b1', BODY, MGR)).rejects.toMatchObject({
      response: {
        code: 'PURCHASE_BILL_LINE_INVALID',
        details: { reason: 'unknown' },
      },
    });
    await expect(s.service.create('b2', BODY, MGR)).rejects.toMatchObject({
      response: { code: 'SUPPLIER_INVALID' },
    });
  });

  it('STAFF and ACCOUNTANT can’t enter bills', async () => {
    for (const actor of [STAFF, ACCT]) {
      const s = setup();
      await expect(s.service.create('b1', BODY, actor)).rejects.toMatchObject({
        response: { code: 'ROLE_REQUIRED' },
      });
    }
  });

  it('preview computes without writing', async () => {
    const s = setup();
    const p = await s.service.preview(
      'b1',
      { ...BODY, lines: [{ ...BODY.lines[0], unitPrice: 950 }] },
      MGR,
    );
    expect(p).toMatchObject({
      matchStatus: 'mismatch',
      dueDate: '2026-11-19',
      duplicateOf: null,
    });
    expect(p.lines[0]).toMatchObject({
      matchStatus: 'price_over',
      grnNumber: 'GRN-0001',
    });
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.tx.purchaseBill.create).not.toHaveBeenCalled();
  });
});

describe('PurchaseBillService.release / cancel', () => {
  it('only an owner releases, with a note; a posted bill can’t be released', async () => {
    const s = setup();
    await expect(
      s.service.release('b1', 'bill-1', 'ok', MGR),
    ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
    await expect(
      s.service.release('b1', 'bill-1', '  ', OWNER),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_BILL_RELEASE_NOTE_REQUIRED' },
    });
    const posted = setup({ billStatus: 'posted' });
    await expect(
      posted.service.release('b1', 'bill-1', 'ok', OWNER),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_BILL_NOT_HELD' },
    });
  });

  it('releasing posts: variance split on today’s stock, outbox row in the same transaction', async () => {
    const s = setup({ stockBase: 5 });
    await s.service
      .release('b1', 'bill-1', 'Supplier raised prices, agreed by phone', OWNER)
      .catch(() => undefined);
    expect(s.tx.purchaseBill.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'posted',
          releasedBy: 'u-own',
          // 1,000 × 5 / 20 on hand.
          revaluedAmount: '250.00',
          varianceAccountAmount: '750.00',
        }),
      }),
    );
    expect(s.tx.accountingOutbox.createMany).toHaveBeenCalled();
    // The released bill posts one revaluation row for the item.
    expect(s.tx.stockTransaction.create).toHaveBeenCalledTimes(1);
  });

  it('releasing after the s.16(4) deadline moves the claimable ITC to blocked', async () => {
    // Invoice of 10 Jan 2025: claimable until 30 Nov 2025; released later.
    const s = setup({ invoiceDate: '2025-01-10' });
    await s.service
      .release('b1', 'bill-1', 'agreed', OWNER)
      .catch(() => undefined);
    expect(s.tx.purchaseBillLine.updateMany).toHaveBeenCalledWith({
      where: { businessId: 'b1', billId: 'bill-1', itcEligible: true },
      data: { itcEligible: false, itcBlockReason: 'time_barred' },
    });
    expect(s.tx.purchaseBill.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          itcCgst: '0',
          itcSgst: '0',
          itcIgst: '0',
          itcBlocked: '1000.00',
        }),
      }),
    );
    const fresh = setup();
    await fresh.service
      .release('b1', 'bill-1', 'agreed', OWNER)
      .catch(() => undefined);
    expect(fresh.tx.purchaseBill.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({ itcBlocked: expect.anything() }),
      }),
    );
  });

  it('cancelling a held bill gives the quantities and charges back; a posted one can’t be cancelled', async () => {
    const s = setup();
    await s.service
      .cancel('b1', 'bill-1', 'wrong supplier', MGR)
      .catch(() => undefined);
    expect(
      s.executed.some((t) =>
        t.includes('"billed_qty" = greatest("billed_qty" -'),
      ),
    ).toBe(true);
    expect(s.executed.some((t) => t.includes('"charges_bill_id" = NULL'))).toBe(
      true,
    );
    expect(s.tx.purchaseBill.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'cancelled' }),
      }),
    );
    const posted = setup({ billStatus: 'posted' });
    await expect(
      posted.service.cancel('b1', 'bill-1', undefined, MGR),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_BILL_NOT_HELD' },
    });
  });
});

describe('PurchaseBillService.registerCsv', () => {
  it('refuses a reversed or too-long range', async () => {
    const s = setup();
    await expect(
      s.service.registerCsv(
        'b1',
        { from: '2026-10-20', to: '2026-10-01' },
        ACCT,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_BILL_RANGE_INVALID' },
    });
    await expect(
      s.service.registerCsv(
        'b1',
        { from: '2025-01-01', to: '2026-10-01' },
        ACCT,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_BILL_RANGE_INVALID' },
    });
  });

  it('posted bills by invoice date, scoped to the business, with tax heads and no supplier contact or bank', async () => {
    const s = setup();
    s.tx.purchaseBill.findMany.mockResolvedValueOnce([
      {
        number: 1,
        status: 'posted',
        matchStatus: 'matched',
        supplierInvoiceNo: 'PT/118',
        supplierInvoiceDate: new Date('2026-10-20T00:00:00Z'),
        financialYear: '2026-27',
        supplierGstin: GSTIN,
        supplierStateCode: '27',
        placeOfSupply: '27',
        supplyType: 'intra',
        taxableAmount: D(18200),
        cgstAmount: D(455),
        sgstAmount: D(455),
        igstAmount: D(0),
        roundOff: D(0),
        totalAmount: D(19110),
        itcCgst: D(455),
        itcSgst: D(455),
        itcIgst: D(0),
        itcBlocked: D(0),
        varianceAmount: D(200),
        dueDate: new Date('2026-11-19T00:00:00Z'),
        supplier: { name: 'Pune Textiles' },
        lines: [{ receipt: { number: 2 } }, { receipt: { number: 1 } }],
      },
    ] as never);
    const { csv, rows } = await s.service.registerCsv(
      'b1',
      { from: '2026-10-01', to: '2026-10-31' },
      ACCT,
    );
    expect(rows).toBe(1);
    const [head, row] = csv.split('\n');
    expect(head).not.toMatch(/bank|ifsc|account|phone|email|contact/i);
    expect(row).toContain('PB-0001');
    expect(row).toContain('GRN-0001 GRN-0002');
    expect(row).toContain('19110.00');
    expect(s.tx.purchaseBill.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          businessId: 'b1',
          status: { in: ['posted'] },
        }),
      }),
    );
    expect(s.tx.auditLog.create).toHaveBeenCalled();
  });
});

describe('PurchaseBillService reads', () => {
  it('a bill of another business is not found', async () => {
    const s = setup();
    await expect(s.service.findById('b1', 'bill-x')).rejects.toMatchObject({
      response: { code: 'PURCHASE_BILL_NOT_FOUND' },
    });
    expect(s.tx.purchaseBill.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'bill-x', businessId: 'b1' } }),
    );
  });
});
