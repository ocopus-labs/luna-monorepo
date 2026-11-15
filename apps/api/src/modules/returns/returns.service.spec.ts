/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- jest mocks are untyped and async by contract */
import { Prisma } from '@prisma/client';
import { ReturnsService } from './returns.service';
import type { CreateReturnDto } from './dto';

// ORD-4 returns service over a hand-built prisma/tx double and a stubbed
// RETURN_REFUNDS port: the server prices the lines (never the client), the
// returned-quantity cap is read under the order lock, idempotency, tenant
// scoping and the refusals.

const BIZ = 'biz-1';

const pricedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  orderNumber: 'ORD-1',
  invoiceNumber: 'INV2627/000010',
  invoicedAt: new Date('2026-10-20T10:00:00Z'),
  status: 'completed',
  paymentStatus: 'paid',
  orderSource: 'pos',
  currency: 'INR',
  items: [
    {
      id: 'l-shirt',
      name: 'Shirt',
      menuItemId: 'm-shirt',
      quantity: 3,
      totalPrice: 3000,
      taxRate: 5,
    },
    { id: 'l-cap', name: 'Cap', quantity: 1, totalPrice: 500, taxRate: 18 },
    {
      id: 'l-x',
      name: 'Gone',
      quantity: 1,
      totalPrice: 100,
      status: 'cancelled',
    },
  ],
  pricing: {
    subtotal: 3500,
    discountAmount: 350,
    taxAmount: 216,
    total: 3366,
    taxBreakdown: {
      items: [
        { itemId: 'l-shirt', taxableValue: 2700, taxRate: 5, totalTax: 135 },
        { itemId: 'l-cap', taxableValue: 450, taxRate: 18, totalTax: 81 },
      ],
    },
  },
  ...overrides,
});

/** F-15: the credit note's HSN fallback, read only when a line needs it. */
const businessDouble = (type = 'retail') => ({
  findUnique: jest.fn(async ({ where }: { where: unknown }) => {
    expect(where).toEqual({ id: BIZ });
    return { type };
  }),
});

function setup(
  opts: {
    order?: Record<string, unknown> | null;
    locked?: boolean;
    prior?: Array<Record<string, unknown>>;
    existing?: Record<string, unknown> | null;
    legacyRestock?: Array<Record<string, unknown>>;
    commissions?: Array<Record<string, unknown>>;
    businessType?: string;
  } = {},
) {
  const calls: string[] = [];
  const reversals: any[] = [];
  const order = opts.order === undefined ? pricedOrder() : opts.order;
  const created: any[] = [];
  const tx = {
    $queryRawUnsafe: jest.fn(async (sql: string, ...args: unknown[]) => {
      calls.push(`lock:${args[1] as string}`);
      expect(sql).toContain('FOR UPDATE');
      return opts.locked === false ? [] : [{ id: args[0] }];
    }),
    order: {
      findFirst: jest.fn(async ({ where }: any) => {
        calls.push('order.findFirst');
        expect(where.businessId).toBe(BIZ);
        return order;
      }),
    },
    salesReturnLine: {
      groupBy: jest.fn(async ({ where }: any) => {
        calls.push('returnedSoFar');
        expect(where).toEqual({ businessId: BIZ, orderId: 'o-1' });
        return opts.prior ?? [];
      }),
      createMany: jest.fn(async ({ data }: any) => {
        calls.push('salesReturnLine.createMany');
        for (const l of data) expect(l.businessId).toBe(BIZ);
        created[created.length - 1].lines.push(...data);
        return { count: data.length };
      }),
    },
    salesReturn: {
      create: jest.fn(async ({ data }: any) => {
        calls.push('salesReturn.create');
        expect(data.businessId).toBe(BIZ);
        const row = { ...data, lines: [] as any[] };
        created.push(row);
        return { ...data };
      }),
    },
    refund: {
      findMany: jest.fn(async ({ where }: any) => {
        calls.push('legacyRestocked');
        expect(where.businessId).toBe(BIZ);
        expect(where.payment).toEqual({ orderId: 'o-1', businessId: BIZ });
        return opts.legacyRestock ?? [];
      }),
    },
    auditLog: { create: jest.fn(async () => ({})) },
    // RX-20: the commission earned on the order's lines (none by default).
    staffCommission: {
      findMany: jest.fn(async ({ where }: any) => {
        expect(where.businessId).toBe(BIZ);
        expect(where.orderId).toBe('o-1');
        return (opts.commissions ?? []).filter((r) =>
          where.orderLineId.in.includes(r.orderLineId),
        );
      }),
      createMany: jest.fn(async ({ data }: any) => {
        calls.push('staffCommission.createMany');
        reversals.push(...data);
        return { count: data.length };
      }),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
    salesReturn: {
      findUnique: jest.fn(async ({ where }: any) => {
        expect(where.businessId_idempotencyKey.businessId).toBe(BIZ);
        return opts.existing ?? null;
      }),
    },
    refund: { findMany: jest.fn(async () => []) },
    order: {
      findFirst: jest.fn(async () => ({ paymentStatus: 'partially_refunded' })),
    },
    business: businessDouble(opts.businessType),
  };
  const port = {
    refundReturnTx: jest.fn(async (_tx: unknown, req: any) => {
      calls.push('refundReturnTx');
      return {
        refunds: [
          {
            refundId: 'rf-1',
            paymentId: 'p-1',
            amount: req.amount,
            method:
              req.refundMethod === 'exchange_credit'
                ? 'exchange_credit'
                : 'cash',
            creditNoteNumber: 'INV2627/C000001',
            creditNoteFinancialYear: '2026-27',
          },
        ],
        orderPaymentStatus: 'partially_refunded',
        ...(req.refundMethod !== 'exchange_credit' && {
          drawerRecorded: true,
        }),
        cashForNonCash: null,
        stockStates: [],
        creditAmount: req.refundMethod === 'exchange_credit' ? req.amount : 0,
      };
    }),
    afterReturn: jest.fn(async () => undefined),
  };
  const service = new ReturnsService(prisma as never, port);
  return { service, prisma, tx, port, calls, created, reversals };
}

const dto = (overrides: Partial<CreateReturnDto> = {}): CreateReturnDto => ({
  orderId: 'o-1',
  lines: [{ orderLineId: 'l-shirt', qty: 1, restock: true }],
  idempotencyKey: 'ret-key-0001',
  ...overrides,
});

describe('ReturnsService.createReturn', () => {
  it('prices a partial quantity from the stored pricing (after the discount, plus tax) and refunds that', async () => {
    const { service, port, created } = setup();
    // A client-supplied amount is not part of the contract and is ignored.
    const res = await service.createReturn(
      BIZ,
      'mgr-1',
      {
        ...dto(),
        amount: 1,
      } as never,
      undefined,
      { role: 'restaurant_owner' },
    );
    // 1 of 3 shirts: 2700/3 taxable + 135/3 tax.
    expect(port.refundReturnTx.mock.calls[0][1]).toMatchObject({
      businessId: BIZ,
      orderId: 'o-1',
      amount: 945,
      refundMethod: 'original',
      restock: [{ orderLineId: 'l-shirt', qty: 1 }],
    });
    expect(created[0]).toMatchObject({
      businessId: BIZ,
      taxableValue: 900,
      taxValue: 45,
      totalValue: 945,
      refundIds: ['rf-1'],
      currency: 'INR',
    });
    expect(created[0].lines[0]).toMatchObject({
      businessId: BIZ,
      orderLineId: 'l-shirt',
      quantity: 1,
      lineQuantity: 3,
      totalValue: 945,
      restock: true,
    });
    expect(res.salesReturn.totalValue).toBe('945.00');
    expect(res.salesReturn.refunds[0].creditNoteNumber).toBe('INV2627/C000001');
    expect(res.orderPaymentStatus).toBe('partially_refunded');
  });

  it('takes the order lock before reading what was returned, and refunds before writing the return', async () => {
    const { service, calls } = setup();
    await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
      role: 'restaurant_owner',
    });
    expect(calls).toEqual([
      `lock:${BIZ}`,
      'order.findFirst',
      'returnedSoFar',
      'legacyRestocked',
      'refundReturnTx',
      'salesReturn.create',
      'salesReturnLine.createMany',
    ]);
  });

  it('caps the quantity by earlier returns (the over-return a racing request would make)', async () => {
    const { service, port } = setup({
      prior: [
        {
          orderLineId: 'l-shirt',
          _sum: {
            quantity: 2,
            taxableValue: new Prisma.Decimal(1800),
            taxValue: new Prisma.Decimal(90),
          },
        },
      ],
    });
    await expect(
      service.createReturn(
        BIZ,
        'mgr-1',
        dto({ lines: [{ orderLineId: 'l-shirt', qty: 2 }] }),
        undefined,
        { role: 'restaurant_owner' },
      ),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        code: 'RETURN_LINE_INVALID',
        details: { orderLineId: 'l-shirt', returnableQty: 1 },
      },
    });
    expect(port.refundReturnTx).not.toHaveBeenCalled();
  });

  it('B2: units an amount refund already put back on the shelf count as returned', async () => {
    const { service, port } = setup({
      legacyRestock: [
        { restock: [{ orderLineId: 'l-shirt', qty: 2 }] },
        { restock: [{ orderLineId: 'l-cap', qty: 1 }] },
      ],
    });
    // Cap gone; 1 shirt left, valued as the remainder of the line.
    await expect(
      service.createReturn(
        BIZ,
        'mgr-1',
        dto({ lines: [{ orderLineId: 'l-cap', qty: 1 }] }),
        undefined,
        { role: 'restaurant_owner' },
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'RETURN_LINE_INVALID',
        details: { returnableQty: 0 },
      },
    });
    await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
      role: 'restaurant_owner',
    });
    expect(port.refundReturnTx.mock.calls[0][1]).toMatchObject({
      amount: 945,
      taxable: 900,
      tax: 45,
    });
  });

  it('the last unit gets exactly what is left of the line', async () => {
    const { service, port } = setup({
      prior: [
        {
          orderLineId: 'l-shirt',
          _sum: { quantity: 2, taxableValue: 1800, taxValue: 90 },
        },
      ],
    });
    await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
      role: 'restaurant_owner',
    });
    expect(port.refundReturnTx.mock.calls[0][1].amount).toBe(945);
  });

  it.each([
    ['a line not on the bill', [{ orderLineId: 'l-nope', qty: 1 }]],
    ['a cancelled line', [{ orderLineId: 'l-x', qty: 1 }]],
    [
      'the same line twice',
      [
        { orderLineId: 'l-cap', qty: 1 },
        { orderLineId: 'l-cap', qty: 1 },
      ],
    ],
    ['more than the line has', [{ orderLineId: 'l-cap', qty: 2 }]],
  ])('refuses %s with 422 RETURN_LINE_INVALID', async (_name, lines) => {
    const { service, port } = setup();
    await expect(
      service.createReturn(BIZ, 'mgr-1', dto({ lines }), undefined, {
        role: 'restaurant_owner',
      }),
    ).rejects.toMatchObject({ response: { code: 'RETURN_LINE_INVALID' } });
    expect(port.refundReturnTx).not.toHaveBeenCalled();
  });

  it.each([
    ['unpaid', { paymentStatus: 'pending' }],
    ['partly paid', { paymentStatus: 'partial' }],
    ['fully refunded', { paymentStatus: 'refunded' }],
    ['cancelled', { status: 'cancelled' }],
    ['still open (it could be re-priced)', { status: 'active' }],
    ['served but not closed', { status: 'served' }],
    ['an app order', { orderSource: 'aggregator' }],
  ])(
    'refuses an order that is %s with 409 RETURN_ORDER_NOT_RETURNABLE',
    async (_n, o) => {
      const { service, port } = setup({ order: pricedOrder(o) });
      await expect(
        service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
          role: 'restaurant_owner',
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'RETURN_ORDER_NOT_RETURNABLE' },
      });
      expect(port.refundReturnTx).not.toHaveBeenCalled();
    },
  );

  it('another business’s order is a 404 (the lock is tenant-scoped) and nothing is refunded', async () => {
    const { service, port, tx } = setup({ locked: false });
    await expect(
      service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
        role: 'restaurant_owner',
      }),
    ).rejects.toMatchObject({
      status: 404,
    });
    expect(tx.$queryRawUnsafe.mock.calls[0][2]).toBe(BIZ);
    expect(port.refundReturnTx).not.toHaveBeenCalled();
  });

  it('scrubs contact details out of the reason', async () => {
    const { service, port, created } = setup();
    await service.createReturn(
      BIZ,
      'mgr-1',
      dto({ reason: 'call me on +91 98765 43210 or a@b.co' }),
      undefined,
      { role: 'restaurant_owner' },
    );
    expect(created[0].reason).toBe('call me on [number] or [email]');
    expect(port.refundReturnTx.mock.calls[0][1].reason).toBe(
      'call me on [number] or [email]',
    );
  });

  describe('idempotency', () => {
    const existing = (hash: string) => ({
      id: 'ret-1',
      businessId: BIZ,
      orderId: 'o-1',
      settlement: 'refund',
      currency: 'INR',
      taxableValue: 900,
      taxValue: 45,
      totalValue: 945,
      refundIds: [],
      reason: null,
      idempotencyKey: 'ret-key-0001',
      idempotencyHash: hash,
      createdBy: 'mgr-1',
      createdAt: new Date(),
      lines: [],
    });

    it('a retry with the same body returns the recorded return, refunding nothing', async () => {
      const { service, port } = setup({
        existing: existing(ReturnsService.fingerprint(dto())),
      });
      const res = await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
        role: 'restaurant_owner',
      });
      expect(res.idempotentReplay).toBe(true);
      expect(res.salesReturn.id).toBe('ret-1');
      expect(port.refundReturnTx).not.toHaveBeenCalled();
    });

    it('the same key with another body is a 409 IDEMPOTENCY_KEY_REUSED', async () => {
      const { service } = setup({ existing: existing('other-hash') });
      await expect(
        service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
          role: 'restaurant_owner',
        }),
      ).rejects.toMatchObject({
        response: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });
    });

    it('a concurrent send of the same key that lost the race answers with the winner', async () => {
      const { service, prisma } = setup();
      const winner = existing(ReturnsService.fingerprint(dto()));
      prisma.salesReturn.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner);
      prisma.$transaction.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      const res = await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
        role: 'restaurant_owner',
      });
      expect(res.idempotentReplay).toBe(true);
    });
  });
});

describe('ReturnsService.createReturn: credit note HSN fallback (CQ-16, F-15)', () => {
  const run = (order: Record<string, unknown>, businessType?: string) => {
    const ctx = setup({ order, businessType });
    return ctx.service
      .createReturn(BIZ, 'mgr-1', dto(), undefined, {
        role: 'restaurant_owner',
      })
      .then((res) => ({ res, ...ctx }));
  };

  it('every line has its own HSN: the business is not read at all', async () => {
    const { res, prisma, tx } = await run(
      pricedOrder({
        pricing: {
          ...pricedOrder().pricing,
          taxBreakdown: {
            items: [
              {
                itemId: 'l-shirt',
                taxableValue: 2700,
                taxRate: 5,
                totalTax: 135,
                taxCode: '6205',
              },
              {
                itemId: 'l-cap',
                taxableValue: 450,
                taxRate: 18,
                totalTax: 81,
                taxCode: '6505',
              },
            ],
          },
        },
      }),
    );
    expect(res.salesReturn.lines.map((l) => l.hsn)).toEqual(['6205']);
    expect(prisma.business.findUnique).not.toHaveBeenCalled();
    // Nor as a relation of the locked bill (one statement fewer).
    expect(tx.order.findFirst.mock.calls[0][0].select).not.toHaveProperty(
      'business',
    );
  });

  it('a line without one takes the type’s default (food service: SAC 996331), read once after the commit', async () => {
    const { res, prisma, port } = await run(pricedOrder(), 'restaurant');
    expect(res.salesReturn.lines.map((l) => l.hsn)).toEqual(['996331']);
    expect(prisma.business.findUnique).toHaveBeenCalledTimes(1);
    // Outside the transaction: after the post-commit drawer step.
    expect(
      prisma.business.findUnique.mock.invocationCallOrder[0],
    ).toBeGreaterThan(port.afterReturn.mock.invocationCallOrder[0]);
  });

  it('retail has no default: a line without a code prints none, as the invoice', async () => {
    const { res, prisma } = await run(pricedOrder(), 'retail');
    expect(res.salesReturn.lines.map((l) => l.hsn)).toEqual([undefined]);
    expect(prisma.business.findUnique).toHaveBeenCalledTimes(1);
  });
});

describe('ReturnsService.priceReturn', () => {
  it('sums several lines', () => {
    const values = new Map([
      [
        'a',
        {
          lineId: 'a',
          name: 'A',
          menuItemId: null,
          quantity: 2,
          taxRate: 5,
          taxable: 200,
          tax: 10,
          total: 210,
        },
      ],
      [
        'b',
        {
          lineId: 'b',
          name: 'B',
          menuItemId: null,
          quantity: 1,
          taxRate: 18,
          taxable: 100,
          tax: 18,
          total: 118,
        },
      ],
    ]);
    const priced = ReturnsService.priceReturn(
      {
        lines: [
          { orderLineId: 'a', qty: 1 },
          { orderLineId: 'b', qty: 1 },
        ],
      },
      values,
      new Map(),
    );
    expect(priced).toMatchObject({ taxable: 200, tax: 23, total: 223 });
  });
});

describe('ReturnsService exchange credit (ORD-5)', () => {
  it('a return settled exchange_credit holds its whole value as credit on the return, credit note still issued', async () => {
    const { service, port, created } = setup();
    const res = await service.createReturn(
      BIZ,
      'mgr-1',
      dto({ refundMethod: 'exchange_credit' }),
      undefined,
      { role: 'restaurant_owner' },
    );
    expect(port.refundReturnTx.mock.calls[0][1]).toMatchObject({
      refundMethod: 'exchange_credit',
      amount: 945,
    });
    expect(created[0]).toMatchObject({
      settlement: 'exchange_credit',
      creditAmount: 945,
      creditBalance: 945,
    });
    expect(res.salesReturn).toMatchObject({
      settlement: 'exchange_credit',
      creditAmount: '945.00',
      creditBalance: '945.00',
      creditExpiresAt: null,
    });
    expect(res.salesReturn.refunds[0]).toMatchObject({
      method: 'exchange_credit',
      creditNoteNumber: 'INV2627/C000001',
    });
    expect(res.drawerRecorded).toBeUndefined();
  });

  it('a money return carries no credit', async () => {
    const { service, created } = setup();
    const res = await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
      role: 'restaurant_owner',
    });
    expect(created[0].settlement).toBe('refund');
    expect(created[0].creditAmount).toBeUndefined();
    expect(res.salesReturn.creditBalance).toBeNull();
  });

  it('settlementOf: all credit, part credit, none', () => {
    expect(ReturnsService.settlementOf(100, 100)).toBe('exchange_credit');
    expect(ReturnsService.settlementOf(40, 100)).toBe('mixed');
    expect(ReturnsService.settlementOf(0, 100)).toBe('refund');
  });

  it('the refund method is part of the idempotency fingerprint', () => {
    expect(ReturnsService.fingerprint(dto())).not.toBe(
      ReturnsService.fingerprint(dto({ refundMethod: 'exchange_credit' })),
    );
  });
});

describe('ReturnsService.quoteReturn (return sheet preview)', () => {
  function quoteSetup(order: Record<string, unknown> | null = pricedOrder()) {
    const prisma = {
      order: {
        findFirst: jest.fn(async ({ where }: any) => {
          expect(where.businessId).toBe(BIZ);
          return order;
        }),
      },
      salesReturnLine: {
        groupBy: jest.fn(async () => [
          {
            orderLineId: 'l-shirt',
            _sum: { quantity: 1, taxableValue: 900, taxValue: 45 },
          },
        ]),
      },
      refund: { findMany: jest.fn(async () => []) },
      $transaction: jest.fn(),
      salesReturn: { create: jest.fn() },
    };
    const port = { refundReturnTx: jest.fn(), afterReturn: jest.fn() };
    return {
      service: new ReturnsService(prisma as never, port),
      prisma,
      port,
    };
  }

  it('prices the lines exactly as a return would, the last units taking the remainder, writing nothing', async () => {
    const { service, prisma, port } = quoteSetup();
    const q = await service.quoteReturn(BIZ, {
      orderId: 'o-1',
      lines: [
        { orderLineId: 'l-shirt', qty: 2 },
        { orderLineId: 'l-cap', qty: 1 },
      ],
    });
    // 1 shirt returned earlier: the last 2 get 2700 − 900 and 135 − 45.
    expect(q.lines[0]).toMatchObject({
      orderLineId: 'l-shirt',
      qty: 2,
      taxableValue: 1800,
      taxValue: 90,
      totalValue: 1890,
    });
    expect(q.lines[1].totalValue).toBe(531);
    expect(q.totalValue).toBe(2421);
    expect(q.currency).toBe('INR');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.salesReturn.create).not.toHaveBeenCalled();
    expect(port.refundReturnTx).not.toHaveBeenCalled();
  });

  it('refuses more than is left to return (RETURN_LINE_INVALID)', async () => {
    const { service } = quoteSetup();
    await expect(
      service.quoteReturn(BIZ, {
        orderId: 'o-1',
        lines: [{ orderLineId: 'l-shirt', qty: 3 }],
      }),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_LINE_INVALID' },
    });
  });

  it('an open bill is refused like the return itself; another business’s order is a 404', async () => {
    await expect(
      quoteSetup(pricedOrder({ status: 'served' })).service.quoteReturn(BIZ, {
        orderId: 'o-1',
        lines: [{ orderLineId: 'l-cap', qty: 1 }],
      }),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_ORDER_NOT_RETURNABLE' },
    });
    await expect(
      quoteSetup(null).service.quoteReturn(BIZ, {
        orderId: 'o-1',
        lines: [{ orderLineId: 'l-cap', qty: 1 }],
      }),
    ).rejects.toThrow('Order not found');
  });
});

describe('ReturnsService.getCredit by the slip short number (QA-F2 POS-1)', () => {
  const ID = 'e72084d6-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
  function db() {
    return {
      salesReturn: {
        findMany: jest.fn(async ({ where }: any) => {
          expect(where).toMatchObject({
            businessId: BIZ,
            id: { startsWith: 'e72084d6' },
          });
          return [{ id: ID }];
        }),
        findFirst: jest.fn(async ({ where }: any) => {
          expect(where).toEqual({
            id: ID,
            businessId: BIZ,
            creditBalance: { not: null },
          });
          return {
            id: ID,
            orderId: 'o-1',
            currency: 'INR',
            creditAmount: 1000,
            creditBalance: 400,
            creditExpiresAt: null,
          };
        }),
      },
      // CQ-14: whose credit it is, read from its bill in this business.
      order: {
        findFirst: jest.fn(async ({ where }: any) => {
          expect(where).toEqual({ id: 'o-1', businessId: BIZ });
          return { customerId: 'c-1' };
        }),
      },
      returnCreditRedemption: {
        findMany: jest.fn(async () => [
          {
            paymentId: 'p-1',
            orderId: 'o-2',
            amount: 600,
            balanceAfter: 400,
            createdAt: new Date('2026-10-27T10:00:00Z'),
          },
        ]),
      },
    };
  }

  it('answers with the full id and reads the spends by it, not by the typed number', async () => {
    const prisma = db();
    const service = new ReturnsService(prisma as never, {} as never);
    const res = await service.getCredit(BIZ, 'E72084D6');
    expect(res).toMatchObject({ creditId: ID, creditBalance: 400 });
    expect(res.redemptions).toHaveLength(1);
    expect(prisma.returnCreditRedemption.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { businessId: BIZ, returnId: ID } }),
    );
  });

  it('STAFF get the balance without the spends', async () => {
    const prisma = db();
    const service = new ReturnsService(prisma as never, {} as never);
    const res = await service.getCredit(BIZ, 'e72084d6', {
      withRedemptions: false,
    });
    expect(res.redemptions).toEqual([]);
    expect(prisma.returnCreditRedemption.findMany).not.toHaveBeenCalled();
  });
});

describe('ReturnsService.listReturns', () => {
  it('filters by settlement in this business and adds the bill numbers', async () => {
    const row = {
      id: 'r-1',
      businessId: BIZ,
      orderId: 'o-1',
      settlement: 'exchange_credit',
      currency: 'INR',
      taxableValue: 900,
      taxValue: 45,
      totalValue: 945,
      refundIds: [],
      creditAmount: 945,
      creditBalance: 945,
      creditExpiresAt: null,
      reason: null,
      createdBy: 'mgr-1',
      createdAt: new Date('2026-10-21T10:00:00Z'),
      lines: [],
    };
    const prisma = {
      salesReturn: {
        findMany: jest.fn(async ({ where }: any) => {
          expect(where).toEqual({
            businessId: BIZ,
            settlement: 'exchange_credit',
          });
          return [row];
        }),
      },
      order: {
        findMany: jest.fn(async ({ where }: any) => {
          expect(where).toEqual({ businessId: BIZ, id: { in: ['o-1'] } });
          return [
            {
              id: 'o-1',
              orderNumber: 'ORD-1',
              invoiceNumber: 'INV2627/000010',
            },
          ];
        }),
      },
      refund: { findMany: jest.fn(async () => []) },
    };
    const service = new ReturnsService(prisma as never, {} as never);
    const res = await service.listReturns(BIZ, {
      settlement: 'exchange_credit',
    });
    expect(res.returns[0]).toMatchObject({
      id: 'r-1',
      orderNumber: 'ORD-1',
      invoiceNumber: 'INV2627/000010',
      creditBalance: '945.00',
    });
  });
});

describe('ReturnsService.createReturn: STAFF return limit (RX-19)', () => {
  /** setup() with the business's settings readable in the transaction. */
  function staffSetup(settings: unknown) {
    const s = setup();
    const findFirst = jest.fn(async ({ where }: any) => {
      s.calls.push('business.settings');
      expect(where).toEqual({ id: BIZ });
      return { settings };
    });
    (s.tx as any).business = { findFirst };
    return { ...s, findFirst };
  }

  it('a STAFF return within the limit goes through, the limit read under the lock after pricing', async () => {
    const { service, calls, port } = staffSetup({ staffReturnLimit: 1000 });
    const res = await service.createReturn(BIZ, 'staff-1', dto(), undefined, {
      role: 'staff',
    });
    expect(res.salesReturn.totalValue).toBe('945.00');
    expect(port.refundReturnTx).toHaveBeenCalledTimes(1);
    expect(calls.slice(0, 6)).toEqual([
      `lock:${BIZ}`,
      'order.findFirst',
      'returnedSoFar',
      'legacyRestocked',
      'business.settings',
      'refundReturnTx',
    ]);
  });

  it('exactly at the limit is allowed (whole paise)', async () => {
    const { service } = staffSetup({ staffReturnLimit: 945 });
    await expect(
      service.createReturn(BIZ, 'staff-1', dto(), undefined, { role: 'staff' }),
    ).resolves.toBeDefined();
  });

  it('over the limit: 403 on the server-priced value, nothing refunded or written', async () => {
    const { service, port, created } = staffSetup({ staffReturnLimit: 944.99 });
    await expect(
      service.createReturn(
        BIZ,
        'staff-1',
        // A client amount is never what is checked.
        { ...dto(), amount: 1 } as never,
        undefined,
        { role: 'staff' },
      ),
    ).rejects.toMatchObject({
      status: 403,
      response: {
        code: 'RETAIL_TILL_STAFF_RETURN_LIMIT',
        details: { value: 945, limit: 944.99 },
      },
    });
    expect(port.refundReturnTx).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it('no limit set (or 0): STAFF make no returns', async () => {
    for (const settings of [{}, { staffReturnLimit: 0 }, null]) {
      const { service, port } = staffSetup(settings);
      await expect(
        service.createReturn(BIZ, 'staff-1', dto(), undefined, {
          role: 'staff',
        }),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'RETAIL_TILL_STAFF_RETURN_LIMIT' },
      });
      expect(port.refundReturnTx).not.toHaveBeenCalled();
    }
  });

  it('per bill: earlier returns on it count toward the limit (no splitting a big return)', async () => {
    const s = setup({
      prior: [
        {
          orderLineId: 'l-shirt',
          _sum: {
            quantity: 1,
            taxableValue: new Prisma.Decimal(900),
            taxValue: new Prisma.Decimal(45),
          },
        },
      ],
    });
    (s.tx as any).business = {
      findFirst: jest.fn(async () => ({
        settings: { staffReturnLimit: 1500 },
      })),
    };
    // 945 already given back + 945 now = 1,890 > 1,500.
    await expect(
      s.service.createReturn(BIZ, 'staff-1', dto(), undefined, {
        role: 'staff',
      }),
    ).rejects.toMatchObject({
      status: 403,
      response: {
        code: 'RETAIL_TILL_STAFF_RETURN_LIMIT',
        details: { value: 945, returnedBefore: 945, limit: 1500 },
      },
    });
    expect(s.port.refundReturnTx).not.toHaveBeenCalled();
  });

  it.each(['cash', 'other'])(
    'STAFF may not refund by %s (only original or exchange credit)',
    async (refundMethod) => {
      const { service, port, findFirst } = staffSetup({
        staffReturnLimit: 100000,
      });
      await expect(
        service.createReturn(
          BIZ,
          'staff-1',
          dto({ refundMethod } as never),
          undefined,
          { role: 'staff' },
        ),
      ).rejects.toMatchObject({
        status: 403,
        response: {
          code: 'RETAIL_TILL_STAFF_REFUND_METHOD',
          details: { refundMethod },
        },
      });
      expect(port.refundReturnTx).not.toHaveBeenCalled();
      expect(findFirst).not.toHaveBeenCalled();
    },
  );

  it('STAFF may give exchange credit within the limit', async () => {
    const { service, port } = staffSetup({ staffReturnLimit: 1000 });
    await service.createReturn(
      BIZ,
      'staff-1',
      dto({ refundMethod: 'exchange_credit' } as never),
      undefined,
      { role: 'staff' },
    );
    expect(port.refundReturnTx.mock.calls[0][1]).toMatchObject({
      amount: 945,
      refundMethod: 'exchange_credit',
    });
  });

  it('fails closed: a missing or unknown role is capped like STAFF', async () => {
    for (const role of [undefined, null, 'accountant', 'weird']) {
      const { service, port } = staffSetup({});
      await expect(
        service.createReturn(BIZ, 'u-1', dto(), undefined, { role }),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'RETAIL_TILL_STAFF_RETURN_LIMIT' },
      });
      expect(port.refundReturnTx).not.toHaveBeenCalled();
    }
  });

  it('a STAFF replay of an existing key answers the stored return, no settings read, no refund', async () => {
    const s = setup({
      existing: {
        id: 'sr-1',
        businessId: BIZ,
        orderId: 'o-1',
        idempotencyHash: ReturnsService.fingerprint(dto()),
        lines: [],
        refundIds: [],
        taxableValue: 900,
        taxValue: 45,
        totalValue: 945,
        currency: 'INR',
        settlement: 'refund',
        createdAt: new Date(),
      },
    });
    const findFirst = jest.fn();
    (s.tx as any).business = { findFirst };
    await s.service
      .createReturn(BIZ, 'staff-1', dto(), undefined, { role: 'staff' })
      .catch(() => undefined);
    expect(findFirst).not.toHaveBeenCalled();
    expect(s.port.refundReturnTx).not.toHaveBeenCalled();
  });

  it('MANAGER+ are never capped (the settings are not even read)', async () => {
    const { service, findFirst } = staffSetup({ staffReturnLimit: 1 });
    await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
      role: 'manager',
    });
    await service.createReturn(
      BIZ,
      'own-1',
      dto({ idempotencyKey: 'k2-000000' }),
      undefined,
      { role: 'restaurant_owner' },
    );
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe('ReturnsService.createReturn: commission (RX-20)', () => {
  const earned = (over: Record<string, unknown> = {}) => ({
    businessUserId: 'bu-priya',
    orderLineId: 'l-shirt',
    menuItemId: 'm-shirt',
    itemName: 'Shirt',
    basisAmount: 2700,
    rateType: 'percentage',
    rateValue: 5,
    amount: 135,
    currency: 'INR',
    source: 'staff',
    salesReturnId: null,
    ...over,
  });

  it('reverses the commission on the returned units, in the return transaction', async () => {
    const { service, reversals, calls } = setup({
      order: pricedOrder({ salesStaffId: 'u-priya' }),
      commissions: [earned()],
    });
    await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
      role: 'restaurant_owner',
    });
    // 1 of 3 shirts: a third of 135 earned on a 2,700 basis.
    expect(reversals).toEqual([
      expect.objectContaining({
        businessId: BIZ,
        orderId: 'o-1',
        businessUserId: 'bu-priya',
        orderLineId: 'l-shirt',
        amount: -45,
        basisAmount: -900,
        source: 'staff',
        salesReturnId: expect.any(String),
      }),
    ]);
    expect(calls.indexOf('staffCommission.createMany')).toBeGreaterThan(
      calls.indexOf('salesReturnLine.createMany'),
    );
  });

  it('the return of the last units reverses exactly what is left', async () => {
    const { service, reversals } = setup({
      order: pricedOrder({ salesStaffId: 'u-priya' }),
      prior: [
        {
          orderLineId: 'l-shirt',
          _sum: { quantity: 2, taxableValue: 1800, taxValue: 90 },
        },
      ],
      commissions: [
        earned({ amount: 100 }),
        earned({ amount: -33.33, basisAmount: -900, salesReturnId: 'r-1' }),
        earned({ amount: -33.33, basisAmount: -900, salesReturnId: 'r-2' }),
      ],
    });
    await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
      role: 'restaurant_owner',
    });
    expect(reversals).toHaveLength(1);
    expect(reversals[0].amount).toBe(-33.34);
    expect(reversals[0].basisAmount).toBe(-900);
  });

  it('writes nothing when nobody earned on the returned lines', async () => {
    const { service, tx } = setup({
      order: pricedOrder({ salesStaffId: 'u-priya' }),
      commissions: [earned({ orderLineId: 'l-cap' })],
    });
    await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
      role: 'restaurant_owner',
    });
    expect(tx.staffCommission.createMany).not.toHaveBeenCalled();
  });

  it('a sale that named no salesperson reads no commission at all', async () => {
    const { service, tx } = setup({ commissions: [earned()] });
    await service.createReturn(BIZ, 'mgr-1', dto(), undefined, {
      role: 'restaurant_owner',
    });
    expect(tx.staffCommission.findMany).not.toHaveBeenCalled();
  });
});
