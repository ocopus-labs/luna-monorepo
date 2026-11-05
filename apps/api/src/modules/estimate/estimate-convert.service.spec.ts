/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- hand-built service mocks are untyped */
jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('src/modules/order', () => ({ OrderService: class {} }));

import { BadRequestException } from '@nestjs/common';
import {
  EstimateConvertService,
  orderDiscount,
} from './estimate-convert.service';

/**
 * RX-70 estimate → order. Contracts:
 * - the order is priced from today's catalog: the preview requotes the
 *   catalog lines (no client or stored price sent), marks each line
 *   up/down/same/unavailable/manual, and an item the catalog no longer sells
 *   is dropped and the rest requoted;
 * - converting refuses typed lines unless `dropManualLines`, and refuses
 *   (`ESTIMATE_REPRICED`, with today's total) when the confirmed total is
 *   not today's;
 * - `createOrder` gets a counter sale with today's server basePrice, an
 *   idempotency key per estimate, and `{ orderChannel: 'estimate',
 *   estimateId }` so the claim happens inside the order transaction.
 */

const B = 'biz-A';
const ACTOR = {
  userId: 'u-mgr',
  name: 'Meera',
  role: 'manager',
  context: { ipAddress: '10.0.0.1' },
};
const day = (key: string) => new Date(`${key}T00:00:00Z`);

const STORED = [
  { kind: 'catalog', menuItemId: 'm-1', quantity: 2, variantId: 'v-1' },
  { kind: 'manual', name: 'Fitting', quantity: 1, unitPrice: 150, taxRate: 18 },
  {
    kind: 'catalog',
    menuItemId: 'm-2',
    quantity: 1,
    discount: { type: 'fixed', value: 20 },
  },
];

const before = (
  lineIndex: number,
  kind: string,
  name: string,
  [unit, qty]: [number, number],
) => ({
  lineIndex,
  kind,
  name,
  quantity: qty,
  unitPrice: unit.toFixed(2),
  amount: (unit * qty).toFixed(2),
  discountAmount: '0.00',
});

function estimateRow(over: Record<string, unknown> = {}) {
  return {
    id: 'est-1',
    businessId: B,
    number: 'EST2627/000009',
    status: 'sent',
    customerId: null,
    walkInName: 'Ravi',
    validUntil: day('2026-11-20'),
    lines: STORED,
    discount: null,
    currency: 'INR',
    total: '2350.00',
    updatedAt: new Date('2026-11-04T10:00:00.000Z'),
    pricing: {
      lines: [
        before(0, 'catalog', 'Kettle', [1000, 2]),
        before(1, 'manual', 'Fitting', [150, 1]),
        before(2, 'catalog', 'Filter', [200, 1]),
      ],
      totals: { total: '2350.00' },
    },
    ...over,
  };
}

/** The till's quote over today's catalog; `gone` items are unsellable. */
function fakeQuote(prices: Record<string, number>, gone: string[] = []) {
  return jest.fn((_b: string, dto: any) => {
    const at = dto.items.findIndex((i: any) => gone.includes(i.menuItemId));
    if (at >= 0) {
      return Promise.reject(
        new BadRequestException({
          code: 'ORDER_ITEM_INVALID',
          details: { reason: 'item_unavailable', lineIndex: at },
        }),
      );
    }
    const lines = dto.items.map((i: any, n: number) => ({
      lineIndex: n,
      menuItemId: i.menuItemId,
      name: i.menuItemId,
      quantity: i.quantity,
      basePrice: prices[i.menuItemId],
      modifierUnitPrice: 0,
      totalPrice: prices[i.menuItemId] * i.quantity,
      taxRate: 0,
    }));
    const total = lines.reduce((s: number, l: any) => s + l.totalPrice, 0);
    return Promise.resolve({
      currency: 'INR',
      lines,
      pricing: { subtotal: total, discountAmount: 0, taxAmount: 0, total },
    });
  });
}

function setup(
  o: {
    row?: Record<string, unknown>;
    prices?: Record<string, number>;
    gone?: string[];
  } = {},
) {
  const row = estimateRow(o.row);
  const estimates = {
    owned: jest.fn().mockResolvedValue(row),
    today: jest.fn().mockResolvedValue('2026-11-05'),
    conversionOrderType: jest.fn().mockResolvedValue('counter'),
    get: jest.fn().mockResolvedValue({
      id: row.id,
      status: 'converted',
      convertedOrderId: 'ord-1',
    }),
  };
  const orders = {
    quoteOrder: fakeQuote(o.prices ?? { 'm-1': 1100, 'm-2': 200 }, o.gone),
    createOrder: jest
      .fn()
      .mockResolvedValue({ order: { id: 'ord-1', orderNumber: 'ORD-1' } }),
  };
  const audit = { create: jest.fn().mockResolvedValue({}) };
  const service = new EstimateConvertService(
    estimates as any,
    orders as any,
    audit as any,
  );
  return { service, estimates, orders, audit };
}

const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: any) => e.getResponse() as { code: string; details?: any },
  );

const changes = (p: { lines: { change: string }[] }) =>
  p.lines.map((l) => l.change);

describe('preview', () => {
  it('marks each line up / manual / same against today', async () => {
    const { service } = setup();
    const p = await service.preview(B, ACTOR, 'est-1');
    expect(changes(p)).toEqual(['up', 'manual', 'same']);
    expect(p.lines[0]).toMatchObject({
      before: '2000.00',
      now: '2200.00',
      nowUnit: '1100.00',
    });
    expect(p.lines[1]).toMatchObject({ now: null, nowUnit: null });
    expect(p).toMatchObject({
      orderTotal: '2400.00',
      manualLines: 1,
      unavailableLines: 0,
      changed: true,
    });
  });

  it('a cheaper item today is down', async () => {
    const { service } = setup({ prices: { 'm-1': 900, 'm-2': 200 } });
    expect(changes(await service.preview(B, ACTOR, 'est-1'))).toEqual([
      'down',
      'manual',
      'same',
    ]);
  });

  it('quotes only the catalog lines, with no price and no extra lines', async () => {
    const { service, orders } = setup();
    await service.preview(B, ACTOR, 'est-1');
    const call = orders.quoteOrder.mock.calls[0];
    expect(call).toHaveLength(3);
    const dto = call[1];
    expect(dto.orderType).toBe('counter');
    expect(dto.items.map((i: any) => i.menuItemId)).toEqual(['m-1', 'm-2']);
    for (const i of dto.items) expect(i).not.toHaveProperty('basePrice');
  });

  it('an unsellable item is dropped and the rest requoted', async () => {
    const { service, orders } = setup({ gone: ['m-2'] });
    const p = await service.preview(B, ACTOR, 'est-1');
    expect(changes(p)).toEqual(['up', 'manual', 'unavailable']);
    expect(p.unavailableLines).toBe(1);
    expect(p.orderTotal).toBe('2200.00');
    expect(orders.quoteOrder).toHaveBeenCalledTimes(2);
    expect(
      orders.quoteOrder.mock.calls[1][1].items.map((i: any) => i.menuItemId),
    ).toEqual(['m-1']);
  });

  it('nothing changed: same lines, same total', async () => {
    const { service } = setup({
      prices: { 'm-1': 1000, 'm-2': 200 },
      row: {
        lines: [STORED[0], STORED[2]],
        pricing: {
          lines: [
            before(0, 'catalog', 'Kettle', [1000, 2]),
            before(1, 'catalog', 'Filter', [200, 1]),
          ],
          totals: { total: '2200.00' },
        },
      },
    });
    const p = await service.preview(B, ACTOR, 'est-1');
    expect(changes(p)).toEqual(['same', 'same']);
    expect(p.changed).toBe(false);
  });

  it('another quote error is not swallowed', async () => {
    const { service, orders } = setup();
    orders.quoteOrder.mockRejectedValue(
      new BadRequestException({ code: 'LINE_DISCOUNT_INVALID' }),
    );
    await expect(
      codeOf(service.preview(B, ACTOR, 'est-1')),
    ).resolves.toMatchObject({
      code: 'LINE_DISCOUNT_INVALID',
    });
  });

  it('a declined estimate cannot be converted', async () => {
    const { service, orders } = setup({ row: { status: 'declined' } });
    await expect(
      codeOf(service.preview(B, ACTOR, 'est-1')),
    ).resolves.toMatchObject({
      code: 'ESTIMATE_STATUS_INVALID',
    });
    expect(orders.quoteOrder).not.toHaveBeenCalled();
  });
});

describe('convert', () => {
  it('typed lines without dropManualLines: ESTIMATE_MANUAL_LINES, no order', async () => {
    const { service, orders } = setup();
    await expect(
      codeOf(
        service.convert(B, ACTOR, 'est-1', { expectedTotal: 2400 } as any),
      ),
    ).resolves.toMatchObject({ code: 'ESTIMATE_MANUAL_LINES' });
    expect(orders.createOrder).not.toHaveBeenCalled();
  });

  it("a confirmed total that isn't today's: ESTIMATE_REPRICED with today's total", async () => {
    const { service, orders } = setup();
    const body = await codeOf(
      service.convert(B, ACTOR, 'est-1', {
        expectedTotal: 2350,
        dropManualLines: true,
      }),
    );
    expect(body).toMatchObject({
      code: 'ESTIMATE_REPRICED',
      details: { total: '2400.00' },
    });
    expect(orders.createOrder).not.toHaveBeenCalled();
  });

  it('nothing sellable: ESTIMATE_NOTHING_TO_CONVERT', async () => {
    const { service, orders } = setup({ gone: ['m-1', 'm-2'] });
    await expect(
      codeOf(
        service.convert(B, ACTOR, 'est-1', {
          expectedTotal: 0,
          dropManualLines: true,
        } as any),
      ),
    ).resolves.toMatchObject({ code: 'ESTIMATE_NOTHING_TO_CONVERT' });
    expect(orders.createOrder).not.toHaveBeenCalled();
  });

  it("creates a counter order at today's server price, claiming the estimate", async () => {
    const { service, orders } = setup();
    const res = await service.convert(B, ACTOR, 'est-1', {
      expectedTotal: 2400,
      dropManualLines: true,
    });
    expect(res).toMatchObject({ orderId: 'ord-1', orderNumber: 'ORD-1' });
    const [biz, userId, name, dto, context, options] =
      orders.createOrder.mock.calls[0];
    expect([biz, userId, name, context]).toEqual([
      B,
      ACTOR.userId,
      ACTOR.name,
      ACTOR.context,
    ]);
    // The claim also needs the estimate unchanged and the confirmed total.
    expect(options).toEqual({
      orderChannel: 'estimate',
      estimateId: 'est-1',
      estimateClaim: {
        updatedAt: new Date('2026-11-04T10:00:00.000Z'),
        total: 2400,
      },
    });
    expect(dto).toMatchObject({
      orderType: 'counter',
      idempotencyKey: 'estimate:est-1',
      customerInfo: { name: 'Ravi' },
    });
    expect(dto.items).toEqual([
      {
        menuItemId: 'm-1',
        name: 'm-1',
        quantity: 2,
        basePrice: 1100,
        variantId: 'v-1',
      },
      {
        menuItemId: 'm-2',
        name: 'm-2',
        quantity: 1,
        basePrice: 200,
        discount: { type: 'fixed', value: 20 },
      },
    ]);
  });

  it('an unsellable line is left off the order', async () => {
    const { service, orders, audit } = setup({ gone: ['m-2'] });
    await service.convert(B, ACTOR, 'est-1', {
      expectedTotal: 2200,
      dropManualLines: true,
    });
    const dto = orders.createOrder.mock.calls[0][3];
    expect(dto.items.map((i: any) => i.menuItemId)).toEqual(['m-1']);
    expect(audit.create.mock.calls[0][5]).toMatchObject({
      orderId: 'ord-1',
      droppedLines: 2,
    });
  });

  it("the estimate's customer goes on the order by id", async () => {
    const { service, orders } = setup({
      row: {
        customerId: 'cust-1',
        walkInName: null,
        lines: [STORED[0]],
        pricing: {
          lines: [before(0, 'catalog', 'Kettle', [1000, 2])],
          totals: { total: '2000.00' },
        },
      },
    });
    await service.convert(B, ACTOR, 'est-1', { expectedTotal: 2200 });
    const dto = orders.createOrder.mock.calls[0][3];
    expect(dto.customerId).toBe('cust-1');
    expect(dto).not.toHaveProperty('customerInfo');
  });
});

describe('convert: replays and the bill discount', () => {
  it('a replay of this conversion returns its order without a second audit row', async () => {
    const { service, orders, audit } = setup();
    orders.createOrder.mockResolvedValue({
      order: { id: 'ord-1', orderNumber: 'ORD-1' },
      idempotentReplay: true,
    });
    const res = await service.convert(B, ACTOR, 'est-1', {
      expectedTotal: 2400,
      dropManualLines: true,
    });
    expect(res.orderId).toBe('ord-1');
    expect(audit.create).not.toHaveBeenCalled();
  });

  it('a replay of someone else’s order under the key is refused', async () => {
    const { service, orders, estimates } = setup();
    orders.createOrder.mockResolvedValue({
      order: { id: 'ord-other', orderNumber: 'ORD-9' },
      idempotentReplay: true,
    });
    estimates.get.mockResolvedValue({
      id: 'est-1',
      status: 'sent',
      convertedOrderId: null,
    });
    const err = await service
      .convert(B, ACTOR, 'est-1', {
        expectedTotal: 2400,
        dropManualLines: true,
      })
      .catch((e: any) => e.getResponse());
    expect(err.code).toBe('ESTIMATE_ALREADY_CONVERTED');
  });
});

describe('orderDiscount', () => {
  const pricing = {
    lines: [
      { kind: 'catalog', amount: '2000.00', discountAmount: '0.00' },
      { kind: 'manual', amount: '8000.00', discountAmount: '0.00' },
    ],
    totals: {},
  };
  it('keeps a percentage as it is', () => {
    expect(
      orderDiscount({
        discount: { type: 'percentage', value: 10 },
        pricing,
      } as any),
    ).toEqual({ type: 'percentage', value: 10 });
  });
  it('gives the order the catalog lines’ share of a fixed amount', () => {
    // ₹500 off ₹10,000, ₹2,000 of it from the catalog: ₹100 on the order.
    expect(
      orderDiscount({
        discount: { type: 'fixed', value: 500 },
        pricing,
      } as any),
    ).toEqual({ type: 'fixed', value: 100 });
  });
  it('the whole amount when every line is from the catalog', () => {
    const all = { lines: [pricing.lines[0]], totals: {} };
    expect(
      orderDiscount({
        discount: { type: 'fixed', value: 500 },
        pricing: all,
      } as any),
    ).toEqual({ type: 'fixed', value: 500 });
  });
});
