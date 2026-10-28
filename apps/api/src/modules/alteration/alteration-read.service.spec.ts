/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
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
  OTHER,
  codeOf,
  saleOrder,
  chargeBill,
  ticketRow,
  separateTicket,
  makeMocks,
  useFieldEncryptionKey,
} from '../../../test/helpers/fake-alteration-env';

/**
 * RX-49 reads: every read carries `businessId`; measurements and notes only
 * with `detail`; the customer as id/name/last4; the charge state.
 */

useFieldEncryptionKey();

describe('get / list', () => {
  it('another business’s ticket is ALTERATION_NOT_FOUND', async () => {
    const m = makeMocks({ tickets: [ticketRow({ businessId: OTHER })] });
    expect(await codeOf(m.service.get(BIZ, 't-1'))).toBe(
      'ALTERATION_NOT_FOUND',
    );
    expect(m.prisma.alterationTicket.findFirst.mock.calls[0][0].where).toEqual({
      id: 't-1',
      businessId: BIZ,
    });
  });

  it('get opens the measurements and notes', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    const t = await m.service.get(BIZ, 't-1');
    expect(t.measurements).toEqual([{ label: 'Inseam', value: '31 in' }]);
    expect(t.notes).toBe('call before 6');
    expect(t.customer).toEqual({
      id: 'c-1',
      name: 'Priya Sharma',
      phoneLast4: '3210',
    });
  });

  it('get with detail false (the accountant) hides measurements and notes', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    const t = await m.service.get(BIZ, 't-1', { detail: false });
    expect(t.measurements).toEqual([]);
    expect(t.notes).toBeNull();
  });

  it.each([
    ['a settled bill', {}, true, 'paid'],
    [
      'a bill with money due',
      { balanceDue: '105.00', paymentStatus: 'pending' },
      false,
      'due',
    ],
    ['a refunded bill', { paymentStatus: 'refunded' }, false, 'void'],
    ['a cancelled bill', { status: 'cancelled' }, false, 'void'],
  ])('the charge of %s is paid=%s state=%s', async (_l, bill, paid, state) => {
    const m = makeMocks({
      orders: [saleOrder(), chargeBill(bill)],
      tickets: [separateTicket()],
    });
    const t = await m.service.get(BIZ, 't-1');
    expect(t.charge).toMatchObject({
      mode: 'separate',
      orderId: 'o-charge',
      paid,
      state,
    });
  });

  it('a fully returned charge line is void in the response', async () => {
    const m = makeMocks({
      orders: [saleOrder(), chargeBill()],
      tickets: [separateTicket()],
      returned: { 'l-charge-1': 1 },
    });
    const t = await m.service.get(BIZ, 't-1');
    expect(t.charge).toMatchObject({ paid: false, state: 'void' });
  });

  it('no returned-quantity read for tickets without a charge', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    await m.service.get(BIZ, 't-1');
    expect(m.prisma.salesReturnLine.groupBy).not.toHaveBeenCalled();
  });

  it('list shows the customer as id/name/last4 only and omits measurements and notes', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    const res = await m.service.list(BIZ, {});
    expect(res.tickets).toHaveLength(1);
    const [t] = res.tickets;
    expect(t.customer).toEqual({
      id: 'c-1',
      name: 'Priya Sharma',
      phoneLast4: '3210',
    });
    expect(t.measurements).toEqual([]);
    expect(t.notes).toBeNull();
    expect(JSON.stringify(res)).not.toContain('9876543210');
    const sel = m.prisma.customer.findMany.mock.calls[0][0];
    expect(sel.where.businessId).toBe(BIZ);
    expect(sel.select).toEqual({ id: true, name: true, phoneLast4: true });
  });

  it('every list read is scoped by businessId', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    await m.service.list(BIZ, { tailor: 'external' });
    expect(
      m.prisma.alterationTicket.findMany.mock.calls[0][0].where.AND[0]
        .businessId,
    ).toBe(BIZ);
    expect(
      m.prisma.alterationTicket.groupBy.mock.calls[0][0].where.AND[0]
        .businessId,
    ).toBe(BIZ);
    for (const c of m.prisma.alterationTicket.count.mock.calls) {
      expect(c[0].where.AND[0].businessId).toBe(BIZ);
    }
    expect(
      m.prisma.businessUser.findMany.mock.calls[0][0].where.businessId,
    ).toBe(BIZ);
    expect(m.prisma.order.findMany.mock.calls[0][0].where.businessId).toBe(BIZ);
  });
});
