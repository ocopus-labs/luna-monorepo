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
  ACTOR,
  MANAGER,
  codeOf,
  errorOf,
  saleOrder,
  chargeBill,
  ticketRow,
  separateTicket,
  makeMocks,
  useFieldEncryptionKey,
} from '../../../test/helpers/fake-alteration-env';

/**
 * RX-49 handing the garment back: refused while the charge bill owes money,
 * and refused when the charge no longer stands (void) unless a manager
 * waives it (audited).
 */

useFieldEncryptionKey();

describe('collect', () => {
  const readySeparate = () => separateTicket({ status: 'ready' });

  it.each(['received', 'in_progress', 'collected', 'cancelled'])(
    'a %s ticket cannot be collected',
    async (status) => {
      const m = makeMocks({ tickets: [ticketRow({ status })] });
      expect(await codeOf(m.service.collect(BIZ, ACTOR, 't-1'))).toBe(
        'ALTERATION_STATUS_INVALID',
      );
    },
  );

  it('refused with ALTERATION_BALANCE_DUE while the charge bill owes money', async () => {
    const m = makeMocks({
      orders: [
        saleOrder(),
        chargeBill({ balanceDue: '105.00', paymentStatus: 'pending' }),
      ],
      tickets: [readySeparate()],
    });
    const err = await errorOf(m.service.collect(BIZ, ACTOR, 't-1'));
    expect(err).toMatchObject({
      code: 'ALTERATION_BALANCE_DUE',
      details: { orderId: 'o-charge', balanceDue: 105 },
    });
    expect(m.prisma.order.findFirst.mock.calls[0][0].where).toEqual({
      id: 'o-charge',
      businessId: BIZ,
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a manager’s waiveCharge does not skip money that is due', async () => {
    const m = makeMocks({
      orders: [
        saleOrder(),
        chargeBill({ balanceDue: '105.00', paymentStatus: 'pending' }),
      ],
      tickets: [readySeparate()],
    });
    expect(
      await codeOf(
        m.service.collect(BIZ, MANAGER, 't-1', { waiveCharge: true }),
      ),
    ).toBe('ALTERATION_BALANCE_DUE');
  });

  it('allowed when the balance is 0, stamping collectedAt / collectedBy', async () => {
    const m = makeMocks({
      orders: [saleOrder(), chargeBill()],
      tickets: [readySeparate()],
    });
    await m.service.collect(BIZ, ACTOR, 't-1');
    const call = m.tx.alterationTicket.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: 't-1', businessId: BIZ, status: 'ready' });
    expect(call.data.status).toBe('collected');
    expect(call.data.collectedAt).toBeInstanceOf(Date);
    expect(call.data.collectedBy).toBe('u-1');
    expect(m.audits.map((a) => a.action)).toEqual(['alteration.collected']);
    // The returned-quantity read is scoped by business.
    expect(m.prisma.salesReturnLine.groupBy.mock.calls[0][0].where).toEqual({
      businessId: BIZ,
      orderLineId: { in: ['l-charge-1'] },
    });
  });

  it.each([
    [
      'the separate bill is cancelled',
      { orders: [saleOrder(), chargeBill({ status: 'cancelled' })] },
    ],
    [
      'the separate bill is refunded (status)',
      { orders: [saleOrder(), chargeBill({ status: 'refunded' })] },
    ],
    [
      'the separate bill is refunded (payment)',
      { orders: [saleOrder(), chargeBill({ paymentStatus: 'refunded' })] },
    ],
    [
      'the bill is gone (another business)',
      { orders: [saleOrder(), chargeBill({ businessId: OTHER })] },
    ],
    [
      'the line was returned in full',
      { orders: [saleOrder(), chargeBill()], returned: { 'l-charge-1': 1 } },
    ],
  ])('refused with ALTERATION_CHARGE_VOID when %s', async (_l, w) => {
    const m = makeMocks({ ...w, tickets: [readySeparate()] });
    const err = await errorOf(m.service.collect(BIZ, ACTOR, 't-1'));
    expect(err).toMatchObject({
      code: 'ALTERATION_CHARGE_VOID',
      details: { orderId: 'o-charge' },
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a partly returned line (1 of 2) still stands', async () => {
    const m = makeMocks({
      orders: [
        saleOrder(),
        chargeBill({
          items: [
            {
              id: 'l-charge-1',
              name: 'Hemming',
              status: 'pending',
              quantity: 2,
              totalPrice: 210,
            },
          ],
        }),
      ],
      returned: { 'l-charge-1': 1 },
      tickets: [readySeparate()],
    });
    expect(await codeOf(m.service.collect(BIZ, ACTOR, 't-1'))).toBe('ok');
  });

  it('refused with ALTERATION_CHARGE_VOID when a line-mode charge line was cancelled', async () => {
    const sale = saleOrder();
    (sale.items as any[])[1] = {
      ...(sale.items as any[])[1],
      status: 'cancelled',
    };
    const m = makeMocks({
      orders: [sale],
      tickets: [
        ticketRow({
          status: 'ready',
          chargeMode: 'line',
          chargeOrderId: 'o-1',
          chargeItemId: 'l-hem',
        }),
      ],
    });
    expect(await codeOf(m.service.collect(BIZ, ACTOR, 't-1'))).toBe(
      'ALTERATION_CHARGE_VOID',
    );
  });

  it('a manager can waive a void charge; the waiver is audited inside the transaction', async () => {
    const m = makeMocks({
      orders: [saleOrder(), chargeBill({ status: 'cancelled' })],
      tickets: [readySeparate()],
    });
    await m.service.collect(BIZ, MANAGER, 't-1', { waiveCharge: true });
    expect(
      m.tx.alterationTicket.updateMany.mock.calls[0][0].data.collectedBy,
    ).toBe('u-mgr');
    expect(m.audits.map((a) => [a.action, a.inTx])).toEqual([
      ['alteration.charge_waived', true],
      ['alteration.collected', true],
    ]);
    expect(m.audits[0].details).toEqual({
      ticketNumber: 7,
      chargeOrderId: 'o-charge',
    });
  });

  it.each(['staff', 'accountant', null])(
    'waiveCharge by role %s is still refused',
    async (role) => {
      const m = makeMocks({
        orders: [saleOrder(), chargeBill({ status: 'cancelled' })],
        tickets: [readySeparate()],
      });
      expect(
        await codeOf(
          m.service.collect(BIZ, { ...ACTOR, role }, 't-1', {
            waiveCharge: true,
          }),
        ),
      ).toBe('ALTERATION_CHARGE_VOID');
      expect(m.prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('a ticket without a charge is collected without reading any bill', async () => {
    const m = makeMocks({ tickets: [ticketRow({ status: 'ready' })] });
    await m.service.collect(BIZ, ACTOR, 't-1');
    expect(m.prisma.order.findFirst).not.toHaveBeenCalled();
    expect(m.tx.alterationTicket.updateMany).toHaveBeenCalledTimes(1);
  });
});

// ── cancel ──────────────────────────────────────────────────────────────
