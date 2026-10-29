/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- jest mock args and private helpers are untyped */
// CH-10 characterisation: the helpers this PR moves out of OrderService that
// no other spec reached (recorded across a full API run): the line-discount
// guards, the sales-commission re-sync, the tax resolution's capture-time
// and failure paths, the under-charge stamp, the instant-sale guard and
// settle, the sales export, and the null fallbacks of the reads. Pinned
// before the split; they pass unchanged after it.
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common'),
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));
jest.mock('src/lib/reporting', () => ({
  ...jest.requireActual('src/lib/reporting'),
  salesRegisterCount: jest.fn(() => Promise.resolve(2)),
  salesRegister: jest.fn(() => Promise.resolve([{ id: 'r-1' }])),
}));
jest.mock('src/lib/common/utils/finance-range.util', () => ({
  ...jest.requireActual('src/lib/common/utils/finance-range.util'),
  businessFinanceContext: jest.fn(() =>
    Promise.resolve({ timeZone: 'Asia/Kolkata', currency: 'INR' }),
  ),
}));

import { salesRegister } from 'src/lib/reporting';
import { OrderService } from './order.service';
import {
  AT,
  BIZ,
  ch10Service,
  fakePrisma,
  line,
  muteLoggers,
  orderRow,
  type Row,
} from '../../../test/helpers/order-ch10-harness';

muteLoggers();

const priv = (service: OrderService) => service as unknown as Row;

describe('line discount guards (CH-10 characterisation)', () => {
  it.each([
    [
      { type: 'percentage', value: 150 },
      'A percentage line discount can’t exceed 100%.',
    ],
    [{ type: 'fixed', value: -1 }, 'A line discount must be zero or more.'],
  ])('refuses %p', (discount, message) => {
    expect(() =>
      OrderService.assertLineDiscounts([{ totalPrice: 100 }], [{ discount }]),
    ).toThrow(message);
  });

  it('a line with no priced counterpart is judged against 0', () => {
    expect(() =>
      OrderService.assertLineDiscounts(
        [],
        [{ discount: { type: 'fixed', value: 5 } }],
      ),
    ).toThrow('A line discount can’t be more than the line.');
  });

  it('a STAFF void past the cap with the bill discount counted', () => {
    const before = [
      line('a', {
        totalPrice: 100,
        lineDiscount: { type: 'fixed', value: 15, amount: 15 },
      }),
      line('b', { totalPrice: 100 }),
    ];
    const pricing = { discountType: 'percentage', discountValue: 10 } as never;
    expect(() =>
      OrderService.assertLineDiscountShareKept(
        before as never,
        [before[0]] as never,
        pricing,
        {
          role: 'staff',
        },
      ),
    ).toThrow('Ask a manager.');
  });

  it('no line discount left after the edit: nothing to check', () => {
    const before = [
      line('a', { lineDiscount: { type: 'fixed', value: 90, amount: 90 } }),
      line('b'),
    ];
    expect(() =>
      OrderService.assertLineDiscountShareKept(
        before as never,
        [before[1]] as never,
        null,
        {
          role: 'staff',
        },
      ),
    ).not.toThrow();
  });

  it('a line seen by the kitchen through a trail-less order is not', () => {
    expect(
      OrderService.lineSentToKitchen({ auditTrail: null }, line('a') as never),
    ).toBe(false);
  });
});

describe('under-charge stamp and instant-sale guard (CH-10 characterisation)', () => {
  const off = (known?: number) => ({
    online: false,
    underCharged: new Map(known === undefined ? [] : [[0, known]]),
  });

  it('keeps the captured price only when the server charges more', () => {
    expect(
      OrderService.underChargedStamp(off(90) as never, 0, { basePrice: 100 }),
    ).toEqual({
      offlineCapturedUnitPrice: 90,
    });
    expect(
      OrderService.underChargedStamp(off(100) as never, 0, {
        basePrice: 90,
        modifierUnitPrice: 10,
      }),
    ).toEqual({});
    expect(
      OrderService.underChargedStamp(off() as never, 0, { basePrice: 100 }),
    ).toEqual({});
  });

  it.each([
    [{ orderType: 'counter', orderSource: 'online' }, undefined],
    [{ orderType: 'counter' }, { orderSource: 'appointment' }],
    [{ orderType: 'counter' }, { appointmentId: 'ap-1' }],
  ])('only a till sale is paid as it is rung up: %p %p', (dto, options) => {
    expect(() =>
      OrderService.assertInstantSaleAllowed(dto as never, options as never),
    ).toThrow('Only a till sale is paid as it is rung up.');
  });
});

describe('trusted capture time (CH-10 characterisation)', () => {
  const offlineAt = (capturedAt: Date, issuedAt: Date) => ({
    online: false,
    flags: new Set<string>(),
    capturedAt,
    grant: { issuedAt },
  });

  it('CH-FX2: an unreadable capture time inside a grant is untrusted (was passed through)', () => {
    const offline = offlineAt(
      new Date('not a date'),
      new Date('2026-10-01T00:00:00.000Z'),
    );
    expect(OrderService.trustedCaptureAt(offline as never)).toBeNull();
  });

  it('CH-FX2: an unreadable grant issue time makes the capture untrusted', () => {
    const offline = offlineAt(
      new Date(Date.now() - 60_000),
      new Date('not a date'),
    );
    expect(OrderService.trustedCaptureAt(offline as never)).toBeNull();
  });

  it('a readable capture inside the grant is trusted', () => {
    const at = new Date(Date.now() - 60_000);
    const offline = offlineAt(at, new Date(Date.now() - 3_600_000));
    expect(OrderService.trustedCaptureAt(offline as never)).toBe(at);
  });
});

describe('sales commission re-sync (CH-10 characterisation)', () => {
  const tx = (seed: Row = {}): Row => ({
    staffCommission: {
      count: jest.fn(() => Promise.resolve(seed.reversed ?? 0)),
      deleteMany: jest.fn(() => Promise.resolve({ count: 0 })),
      createMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
    businessUser: {
      findMany: jest.fn(() => Promise.resolve(seed.members ?? [])),
    },
    commissionCategoryRate: {
      findMany: jest.fn(() => Promise.resolve(seed.rates ?? [])),
    },
  });
  const order = (over: Row = {}) => ({
    id: 'o-1',
    businessId: BIZ,
    orderNumber: 'ORD-1',
    salesStaffId: 'u-s',
    items: [],
    ...over,
  });
  const sync = (t: Row, o: Row, next: Row) =>
    priv(ch10Service(fakePrisma()).service)
      .pricingDeps()
      .syncSalesCommissionsTx(t, o, next);

  it('a cancelled sale only loses its rows', async () => {
    const t = tx();
    await sync(t, order(), {
      pricing: { subtotal: 0, total: 0 },
      status: 'cancelled',
    });
    expect(t.staffCommission.deleteMany).toHaveBeenCalled();
    expect(t.businessUser.findMany).not.toHaveBeenCalled();
  });

  it('a seller who is no longer on the team earns nothing: no rows written', async () => {
    const t = tx({ members: [] });
    await sync(
      t,
      order({ items: [line('a', { soldBy: 'u-x', menuItemId: undefined })] }),
      {
        pricing: { subtotal: 100, total: 100 },
      },
    );
    expect(t.staffCommission.createMany).not.toHaveBeenCalled();
  });

  it('rows carry the fallbacks: INR and now for an order without them', async () => {
    jest.useFakeTimers({ now: AT });
    const t = tx({
      members: [
        {
          id: 'bu-s',
          userId: 'u-s',
          commissionType: 'percentage',
          commissionValue: '10',
        },
      ],
      rates: [{ categoryId: 'c-hot', rateType: 'flat', rateValue: '3' }],
    });
    await sync(
      t,
      order({ currency: undefined, createdAt: undefined, salesStaffId: null }),
      {
        items: [
          line('a', { soldBy: 'u-s' }),
          line('b', { soldBy: 'u-s', categoryId: undefined }),
        ],
        pricing: { subtotal: 200, total: 200, discountAmount: 0 },
      },
    );
    jest.useRealTimers();
    expect(
      JSON.stringify(t.staffCommission.createMany.mock.calls[0][0]),
    ).toMatchSnapshot();
  });

  it('a sale already returned is left alone', async () => {
    const t = tx({ reversed: 1 });
    await sync(t, order(), { pricing: { subtotal: 0, total: 0 } });
    expect(t.staffCommission.deleteMany).not.toHaveBeenCalled();
  });
});

describe('tax resolution (CH-10 characterisation)', () => {
  const MENU = [{ id: 'm-a', taxCode: '9963', customTaxRate: 12 }];

  it('capture-time inputs: their currency and type, no reads', async () => {
    const prisma = fakePrisma();
    const { service } = ch10Service(prisma);
    const tax = await priv(service).resolveTax(BIZ, null, 5, MENU, 'regular', {
      tax: {
        enabled: true,
        regime: 'gst_india',
        regionCode: '27',
        defaultTaxRate: 5,
      },
      settingsCurrency: 'INR',
      currency: 'INR',
      country: 'IN',
      type: 'retail',
    });
    expect(prisma.business.findUnique).not.toHaveBeenCalled();
    expect(tax.context).toMatchObject({ mode: 'regime', regime: 'gst_india' });
    expect(tax.rateFor('m-a')).toEqual({ taxRate: 12, taxCode: '9963' });
  });

  it('a failed read falls back to the flat rate, keeping the codes under s.9(5)', async () => {
    const prisma = fakePrisma();
    prisma.business.findUnique = jest.fn(() =>
      Promise.reject(new Error('db down')),
    );
    const { service } = ch10Service(prisma);
    priv(service).taxService.getSettings = jest.fn(() =>
      Promise.resolve({
        enabled: true,
        regime: 'gst_india',
        regionCode: '27',
        defaultTaxRate: 5,
      }),
    );
    const tax = await priv(service).resolveTax(BIZ, null, 5, MENU, 'ecom_9_5');
    expect(tax.context).toEqual({ mode: 'flat', orderTaxRegime: 'ecom_9_5' });
    expect(tax.regimeDefaultRate).toBe(0);
    expect(tax.rateFor('m-a')).toEqual({ taxRate: 0, taxCode: '9963' });
  });

  it('capture-time inputs without a string currency or type read the type', async () => {
    const prisma = fakePrisma({ business: { type: 'restaurant' } });
    prisma.customer = { findFirst: jest.fn(() => Promise.resolve(null)) };
    const { service } = ch10Service(prisma);
    const tax = await priv(service).resolveTax(BIZ, 'c-1', 5, MENU, undefined, {
      tax: {
        enabled: true,
        regime: 'gst_india',
        regionCode: '27',
        defaultTaxRate: 5,
      },
      currency: 7,
    });
    expect(prisma.business.findUnique).toHaveBeenCalled();
    expect(tax.context.mode).toBe('regime');
  });
});

describe('instant sale settle (CH-10 characterisation)', () => {
  const settleReq = (over: Row = {}) => ({
    businessId: BIZ,
    staffId: null,
    order: { id: 'o-1', table: null },
    settle: { payments: [] },
    total: 100,
    afterCommit: jest.fn(),
    ...over,
  });

  it('closes a paid counter sale as system, its ready lines served', async () => {
    const current = orderRow({
      orderType: 'counter',
      status: 'ready',
      balanceDue: 0,
      timestamps: null,
      auditTrail: null,
      items: [line('a', { status: 'ready' }), line('b', { status: 'served' })],
    });
    const prisma = fakePrisma({ orders: [current] });
    const { service, lifecycle } = ch10Service(prisma);
    jest.useFakeTimers({ now: AT });
    const res = await priv(service).settleInstantSaleTx(prisma, settleReq());
    jest.useRealTimers();
    expect(res.completed).toBe(true);
    expect(res.tenders).toEqual({ outcomes: [], change: 0 });
    const data = prisma.order.updateMany.mock.calls[0][0];
    expect(data.where).toEqual({ id: 'o-1', businessId: BIZ, status: 'ready' });
    expect(JSON.stringify(data.data)).toMatchSnapshot();
    expect(prisma.auditLog.create.mock.calls[0][0].data.userId).toBeNull();
    expect(lifecycle.onSettle).toHaveBeenCalled();
  });

  it('a status that moved meanwhile is a 409', async () => {
    const prisma = fakePrisma({
      orders: [
        orderRow({ orderType: 'counter', status: 'ready', balanceDue: 0 }),
      ],
    });
    prisma.order.updateMany = jest.fn(() => Promise.resolve({ count: 0 }));
    const { service } = ch10Service(prisma);
    await expect(
      priv(service).settleInstantSaleTx(prisma, settleReq()),
    ).rejects.toThrow(
      'This order was changed by someone else. Refresh and try again.',
    );
  });

  it('a vanished order is a 404', async () => {
    const prisma = fakePrisma({ orders: [] });
    const { service } = ch10Service(prisma);
    await expect(
      priv(service).settleInstantSaleTx(prisma, settleReq()),
    ).rejects.toThrow('Order not found');
  });

  it('offline and re-priced up: writes the gap off first (no staff id: empty)', async () => {
    const prisma = fakePrisma({
      orders: [
        orderRow({ orderType: 'counter', status: 'ready', balanceDue: 20 }),
      ],
    });
    const { service } = ch10Service(prisma);
    const adjust = jest
      .spyOn(service, 'applyOfflinePriceAdjustmentTx')
      .mockResolvedValue(10);
    const offline = { online: false, flags: new Set(['repriced']) };
    const res = await priv(service).settleInstantSaleTx(
      prisma,
      settleReq({ offline, total: 110 }),
    );
    expect(adjust).toHaveBeenCalledWith(prisma, BIZ, 'o-1', '', 110, offline);
    expect(res.completed).toBe(false);
  });
});

describe('read fallbacks (CH-10 characterisation)', () => {
  it('the badges with no row', async () => {
    const { service } = ch10Service(fakePrisma({ raw: [] }));
    expect(await service.getOrderCounts(BIZ, { offlineReview: true })).toEqual({
      pendingApproval: 0,
      open: 0,
      offlineReview: 0,
    });
  });

  it('an order with no audit trail or items', async () => {
    const prisma = fakePrisma({
      orders: [
        orderRow({
          auditTrail: null,
          items: null,
          payments: [],
          business: { name: 'Chai Point' },
        }),
      ],
    });
    const { service } = ch10Service(prisma);
    expect((await service.getOrderById(BIZ, 'o-1')).order.auditTrail).toEqual(
      [],
    );
    const receipt = await service.getOrderReceipt(BIZ, 'o-1');
    expect(receipt.receipt.lines).toEqual([]);
  });

  it('a KOT on an order with no audit trail', async () => {
    const prisma = fakePrisma({ orders: [orderRow({ auditTrail: null })] });
    const { service } = ch10Service(prisma);
    const res = await service.printKot(BIZ, 'o-1', 'u-1');
    expect(res.kot.isReprint).toBe(false);
  });

  it('the sales export: counted, then the register; the audit row', async () => {
    const prisma = fakePrisma();
    prisma.auditLog.create = jest.fn(() => Promise.resolve({}));
    const { service } = ch10Service(prisma);
    const res = await service.exportSales(
      BIZ,
      '2026-10-01T00:00',
      '2026-10-31',
    );
    expect(res.rows).toEqual([{ id: 'r-1' }]);
    expect(res.range).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
    expect((salesRegister as jest.Mock).mock.calls[0][3]).toBeGreaterThan(2);
    await expect(
      service.recordSalesExport({
        businessId: BIZ,
        userId: 'u-1',
        kind: 'sales',
        from: '2026-10-01',
        to: '2026-10-31',
        rows: 1,
      } as never),
    ).resolves.toBeUndefined();
  });

  it('revenue trends: net sales and bills per day, 30 days by default', async () => {
    const reporting = jest.requireMock('src/lib/reporting');
    const byDay = jest
      .spyOn(reporting, 'salesByDay')
      .mockResolvedValue([{ date: '2026-10-20', netSales: 120, bills: 3 }]);
    const { service } = ch10Service(fakePrisma());
    const res = await service.getRevenueTrends(BIZ);
    expect(res).toEqual({
      trends: [{ date: '2026-10-20', revenue: 120, orders: 3 }],
    });
    const arg = byDay.mock.calls[0][1] as Row;
    expect(arg.scope).toBe(BIZ);
    expect(arg.timeZone).toBe('Asia/Kolkata');
    await expect(service.getRevenueTrends(BIZ, 0)).rejects.toThrow(
      'days must be between 1 and',
    );
  });

  it('peak hours: ties rank the earlier hour first', async () => {
    const reporting = jest.requireMock('src/lib/reporting');
    jest.spyOn(reporting, 'placedOrdersByHour').mockResolvedValue([
      { hour: 14, orders: 2, value: 10 },
      { hour: 9, orders: 2, value: 5 },
      { hour: 3, orders: 0, value: 0 },
    ]);
    const { service } = ch10Service(fakePrisma());
    const res = await service.getPeakHours(BIZ);
    expect(res.busiest).toEqual([9, 14]);
    expect(res.hours.map((h) => h.hour)).toEqual([
      '2:00 PM',
      '9:00 AM',
      '3:00 AM',
    ]);
  });
});
