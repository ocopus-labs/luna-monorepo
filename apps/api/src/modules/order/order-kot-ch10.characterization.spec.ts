/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jest mock args are untyped */
// CH-10 characterisation: the KOT print and reprint (printKot, reprintKot,
// recordKotPrint). The branches no other spec reached (recorded across a full
// API run), pinned before the split into order/kot/; they pass unchanged
// after it. Fixtures: test/helpers/order-ch10-harness.ts.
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
jest.mock('src/lib/menu/menu-name-translations', () => ({
  ...jest.requireActual('src/lib/menu/menu-name-translations'),
  loadMenuNameTranslations: jest.fn(() =>
    Promise.resolve(new Map([['m-a', { hi: 'चाय' }]])),
  ),
}));

import { loadMenuNameTranslations } from 'src/lib/menu/menu-name-translations';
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

const offline = (over: Row = {}) => ({
  online: false,
  capturedAt: new Date('2026-10-20T05:00:00.000Z'),
  flags: new Set<string>(),
  commit: jest.fn(() => Promise.resolve()),
  ...over,
});

function written(prisma: Row): Row {
  return prisma.order.updateMany.mock.calls[0][0];
}

describe('KOT print (CH-10 characterisation)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-20T07:00:00.000Z') });
  });
  afterEach(() => jest.useRealTimers());

  it('refuses an order type with no kitchen, logging nothing', async () => {
    const prisma = fakePrisma({ orders: [orderRow({ orderType: 'counter' })] });
    const { service } = ch10Service(prisma);
    await expect(service.printKot(BIZ, 'o-1', 'u-1')).rejects.toThrow(
      'Nothing on this order goes to the kitchen.',
    );
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('refuses an order of only ready-to-serve lines', async () => {
    const items = [line('w', { readyToServe: true, status: 'ready' })];
    const prisma = fakePrisma({ orders: [orderRow({ items })] });
    const { service } = ch10Service(prisma);
    await expect(service.printKot(BIZ, 'o-1', 'u-1')).rejects.toThrow(
      'Nothing on this order goes to the kitchen.',
    );
  });

  it('first print online: stamps kitchen lines, audits, pays the PIN extras', async () => {
    const items = [
      line('a'),
      line('b', { status: 'cancelled' }),
      line('w', { readyToServe: true, status: 'ready' }),
      line('c', {
        kotPrintedAt: '2026-10-19T00:00:00.000Z',
        translations: { mr: 'x' },
      }),
    ];
    const prisma = fakePrisma({ orders: [orderRow({ items })] });
    const { service, lifecycle } = ch10Service(prisma, {
      kotExtras: { tableQrPin: '4821' },
    });
    const res = await service.printKot(BIZ, 'o-1', 'u-1');
    const w = written(prisma);
    expect(w.where).toEqual({ id: 'o-1', businessId: BIZ });
    expect(Object.keys(w.data)).toEqual(['items', 'auditTrail']);
    const stamped = w.data.items as Row[];
    expect(stamped.map((i) => i.kotPrintedAt ?? null)).toEqual([
      '2026-10-20T07:00:00.000Z',
      null,
      null,
      '2026-10-19T00:00:00.000Z',
    ]);
    expect(JSON.stringify(w.data.auditTrail)).toBe(
      JSON.stringify([
        {
          action: 'order.kot_printed',
          performedBy: 'u-1',
          performedAt: '2026-10-20T07:00:00.000Z',
          // CQ-2: `c` was on an earlier ticket, so this print carries only `a`.
          details: { lineIds: ['a'] },
        },
      ]),
    );
    expect(lifecycle.kotExtras).toHaveBeenCalledWith({
      businessId: BIZ,
      order: expect.objectContaining({ id: 'o-1' }),
    });
    expect(loadMenuNameTranslations).toHaveBeenLastCalledWith(prisma, BIZ, [
      'm-a',
    ]);
    expect(JSON.stringify(res)).toMatchSnapshot();
  });

  it('nothing new to stamp: writes only the audit trail, answered as a reprint', async () => {
    const items = [line('a', { kotPrintedAt: '2026-10-19T00:00:00.000Z' })];
    const auditTrail = [{ action: 'order.kot_reprinted', performedBy: 'u-0' }];
    const prisma = fakePrisma({ orders: [orderRow({ items, auditTrail })] });
    const { service } = ch10Service(prisma);
    const res = await service.printKot(BIZ, 'o-1', 'u-1');
    expect(Object.keys(written(prisma).data)).toEqual(['auditTrail']);
    expect(written(prisma).data.auditTrail[1].action).toBe(
      'order.kot_reprinted',
    );
    expect(res.message).toBe('KOT reprint logged');
    expect(res.kot.isReprint).toBe(true);
    expect(res.kot.reprintedAt).toBe('2026-10-20T07:00:00.000Z');
  });

  it('a reprint asked for on a first print is a reprint', async () => {
    const prisma = fakePrisma();
    const { service } = ch10Service(prisma);
    const res = await service.reprintKot(BIZ, 'o-1', 'u-1');
    expect(res.message).toBe('KOT reprint logged');
    expect(written(prisma).data.auditTrail[0].action).toBe(
      'order.kot_reprinted',
    );
  });

  it('offline with the device print time and lines: only those lines, no PIN', async () => {
    const prisma = fakePrisma();
    const { service, lifecycle } = ch10Service(prisma);
    const ctx = offline();
    const res = await service.printKot(BIZ, 'o-1', 'u-1', ctx as never, {
      printedAt: '2026-10-20T04:59:00.000Z',
      lineIds: ['b'],
    });
    const w = written(prisma);
    expect((w.data.items as Row[]).map((i) => i.kotPrintedAt ?? null)).toEqual([
      null,
      '2026-10-20T04:59:00.000Z',
    ]);
    expect(JSON.stringify(w.data.auditTrail[0])).toBe(
      JSON.stringify({
        action: 'order.kot_printed',
        performedBy: 'u-1',
        performedAt: '2026-10-20T04:59:00.000Z',
        details: {
          lineIds: ['b'],
          source: 'offline',
          printedAt: '2026-10-20T04:59:00.000Z',
        },
      }),
    );
    expect(lifecycle.kotExtras).not.toHaveBeenCalled();
    expect(ctx.commit).toHaveBeenCalledWith(prisma, { orderId: 'o-1' });
    expect(res.kot.printedAt).toBe('2026-10-20T07:00:00.000Z');
  });

  it('offline without a device print time: the capture time; an online replay says so', async () => {
    const prisma = fakePrisma();
    const { service } = ch10Service(prisma);
    await service.printKot(
      BIZ,
      'o-1',
      'u-1',
      offline({ online: true }) as never,
    );
    const entry = written(prisma).data.auditTrail[0];
    expect(entry.performedAt).toBe('2026-10-20T05:00:00.000Z');
    expect(entry.details).toEqual({
      lineIds: ['a', 'b'],
      source: 'online',
      printedAt: '2026-10-20T05:00:00.000Z',
    });
  });

  it('an empty device line list stamps nothing', async () => {
    const prisma = fakePrisma();
    const { service } = ch10Service(prisma);
    await service.printKot(BIZ, 'o-1', 'u-1', offline() as never, {
      lineIds: [],
    });
    expect(Object.keys(written(prisma).data)).toEqual(['auditTrail']);
    expect(written(prisma).data.auditTrail[0].details.lineIds).toEqual([]);
  });

  it('a missing order is a 404 before anything is written', async () => {
    const prisma = fakePrisma({ locked: false });
    const { service } = ch10Service(prisma);
    await expect(service.printKot(BIZ, 'o-1', 'u-1')).rejects.toThrow(
      'Order not found',
    );
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('the payload: app order header fields and null fallbacks', async () => {
    const prisma = fakePrisma({
      orders: [
        orderRow({
          dailyNumber: undefined,
          channel: 'swiggy',
          externalOrderId: '4521',
          orderSource: 'aggregator',
        }),
      ],
    });
    const { service } = ch10Service(prisma);
    const res = await service.printKot(BIZ, 'o-1', 'u-1');
    expect(res.kot).toMatchObject({
      dailyNumber: null,
      channel: 'swiggy',
      externalOrderId: '4521',
      orderSource: 'aggregator',
      createdAt: AT,
    });
    expect(Object.keys(res.kot)).toMatchSnapshot();
  });
});
