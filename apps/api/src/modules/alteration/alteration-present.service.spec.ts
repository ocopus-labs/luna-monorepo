/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/menu', () => ({ MenuService: class MenuService {} }));
jest.mock('src/modules/order', () => ({ OrderService: class OrderService {} }));
jest.mock('src/modules/mail', () => ({ MailService: class MailService {} }));
jest.mock('src/modules/notification', () => ({
  NotificationService: class NotificationService {},
  SmsComposerRegistry: class SmsComposerRegistry {},
}));
jest.mock('src/modules/guest-notify', () => ({
  GuestChannelsService: class GuestChannelsService {},
}));

import {
  BIZ,
  chargeBill,
  makeMocks,
  saleOrder,
  separateTicket,
  ticketRow,
  useFieldEncryptionKey,
} from '../../../test/helpers/fake-alteration-env';

/**
 * CS-1b characterization: the whole ticket DTO and every list query, recorded
 * against the RX-49 code before it was split into smaller functions. A diff
 * in these snapshots is a behaviour change.
 */

useFieldEncryptionKey();

const NOW = new Date('2026-10-28T06:30:00Z');
const AT = new Date('2026-10-27T10:00:00Z');
const day = (d: string) => new Date(`${d}T00:00:00Z`);
const fixed = { createdAt: AT, updatedAt: AT };

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
});
afterEach(() => {
  jest.useRealTimers();
});

describe('the ticket DTO', () => {
  it('a separate charge, a team tailor, due today', async () => {
    const m = makeMocks({
      orders: [saleOrder(), chargeBill({ balanceDue: '50.5' })],
      tickets: [
        separateTicket({
          ...fixed,
          status: 'in_progress',
          tailorUserId: 'u-tailor',
          tailorName: null,
          dueDate: day('2026-10-28'),
          notifyCustomer: true,
          locale: 'hi',
        }),
      ],
    });
    m.prisma.businessUser.findMany.mockResolvedValueOnce([
      { userId: 'u-tailor', user: { name: 'Ramesh' } },
    ]);
    expect(await m.service.get(BIZ, 't-1')).toMatchSnapshot();
  });

  it('an outside tailor, overdue, no charge, no detail', async () => {
    const m = makeMocks({
      tickets: [ticketRow({ ...fixed, dueDate: day('2026-10-20') })],
    });
    expect(
      await m.service.get(BIZ, 't-1', { detail: false }),
    ).toMatchSnapshot();
  });

  it('collected, no tailor, no customer, a line charge on a missing line', async () => {
    const m = makeMocks({
      tickets: [
        ticketRow({
          ...fixed,
          status: 'collected',
          collectedAt: AT,
          tailorName: null,
          customerId: null,
          chargeMode: 'line',
          chargeOrderId: 'o-1',
          chargeItemId: 'l-missing',
          dueDate: day('2026-10-20'),
        }),
      ],
    });
    expect(await m.service.get(BIZ, 't-1')).toMatchSnapshot();
    expect(m.prisma.customer.findMany).not.toHaveBeenCalled();
    expect(m.prisma.businessUser.findMany).not.toHaveBeenCalled();
  });

  it('a team tailor who left reads as an empty name', async () => {
    const m = makeMocks({
      tickets: [
        ticketRow({ ...fixed, tailorUserId: 'u-gone', tailorName: null }),
      ],
    });
    const t = await m.service.get(BIZ, 't-1');
    expect(t.tailor).toEqual({ userId: 'u-gone', name: '', external: false });
  });
});

describe('the list queries', () => {
  const queries = [
    ['the board', {}],
    ['an order', { orderId: 'o-1' }],
    ['a customer', { customerId: 'c-1', collectedDays: 30 }],
    ['outside tailors', { tailor: 'external' }],
    ['unassigned', { tailor: 'none' }],
    ['one tailor', { tailor: 'u-tailor' }],
    ['due today', { due: 'today', status: 'received' }],
    ['overdue', { due: 'overdue', limit: 5 }],
  ] as const;

  it.each(queries)('%s', async (_label, query) => {
    const m = makeMocks({ tickets: [ticketRow(fixed)] });
    const t = m.prisma.alterationTicket;
    await m.service.list(BIZ, query);
    expect({
      findMany: t.findMany.mock.calls[0][0],
      groupBy: t.groupBy.mock.calls[0][0],
      counts: t.count.mock.calls.map((c) => c[0]),
    }).toMatchSnapshot();
  });

  it('counts, totals and tailors in the response', async () => {
    const m = makeMocks({ tickets: [] });
    m.prisma.alterationTicket.groupBy.mockResolvedValueOnce([
      { status: 'ready', _count: { _all: 3 } },
      { status: 'received', _count: { _all: 2 } },
      { status: 'cancelled', _count: { _all: 9 } },
    ] as never);
    m.prisma.alterationTicket.count
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(1);
    m.prisma.businessUser.findMany.mockResolvedValueOnce([
      { userId: 'u-1', user: { name: 'Asha' } },
      { userId: 'u-2', user: null },
    ]);
    expect(await m.service.list(BIZ, {})).toEqual({
      tickets: [],
      counts: { received: 2, in_progress: 0, ready: 3, collected: 0 },
      dueToday: 4,
      overdue: 1,
      today: '2026-10-28',
      tailors: [
        { userId: 'u-1', name: 'Asha' },
        { userId: 'u-2', name: '' },
      ],
    });
  });
});
