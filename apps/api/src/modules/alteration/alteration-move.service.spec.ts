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
  codeOf,
  ticketRow,
  makeMocks,
  useFieldEncryptionKey,
} from '../../../test/helpers/fake-alteration-env';

/**
 * RX-49 moving a ticket on the board: the ready notice goes after the move
 * commits, only the first time.
 */

useFieldEncryptionKey();

describe('move', () => {
  it.each([
    ['received', 'in_progress'],
    ['in_progress', 'ready'],
    ['ready', 'in_progress'],
  ])('%s → %s is allowed, optimistic on the old status', async (from, to) => {
    const m = makeMocks({ tickets: [ticketRow({ status: from })] });
    await m.service.move(BIZ, ACTOR, 't-1', to as any);
    expect(m.tx.alterationTicket.updateMany.mock.calls[0][0].where).toEqual({
      id: 't-1',
      businessId: BIZ,
      status: from,
    });
    expect(m.tx.alterationTicket.updateMany.mock.calls[0][0].data.status).toBe(
      to,
    );
  });

  it('ready → collected through move is ALTERATION_STATUS_INVALID', async () => {
    const m = makeMocks({ tickets: [ticketRow({ status: 'ready' })] });
    expect(await codeOf(m.service.move(BIZ, ACTOR, 't-1', 'collected'))).toBe(
      'ALTERATION_STATUS_INVALID',
    );
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['collected', 'cancelled'])(
    'a %s ticket is final',
    async (status) => {
      const m = makeMocks({ tickets: [ticketRow({ status })] });
      for (const to of ['received', 'in_progress', 'ready'] as const) {
        expect(await codeOf(m.service.move(BIZ, ACTOR, 't-1', to))).toBe(
          'ALTERATION_STATUS_INVALID',
        );
      }
      expect(m.prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('a lost race (updateMany count 0) is a conflict and tells nobody', async () => {
    const m = makeMocks({
      tickets: [ticketRow({ status: 'in_progress', notifyCustomer: true })],
      txUpdateCount: 0,
    });
    expect(await codeOf(m.service.move(BIZ, ACTOR, 't-1', 'ready'))).toBe(
      'ALTERATION_STATUS_INVALID',
    );
    expect(m.audit.create).not.toHaveBeenCalled();
    expect(m.notifier.notifyReady).not.toHaveBeenCalled();
  });

  it('the first move to ready with notifyCustomer notifies after the transaction', async () => {
    const m = makeMocks({
      tickets: [ticketRow({ status: 'in_progress', notifyCustomer: true })],
    });
    await m.service.move(BIZ, ACTOR, 't-1', 'ready');
    expect(m.notifier.notifyReady).toHaveBeenCalledWith(BIZ, 't-1');
    expect(m.notifyInTx).toEqual([false]);
    expect(m.notifier.notifyReady.mock.invocationCallOrder[0]).toBeGreaterThan(
      m.audit.create.mock.invocationCallOrder[0],
    );
    expect(
      m.tx.alterationTicket.updateMany.mock.calls[0][0].data.readyAt,
    ).toBeInstanceOf(Date);
  });

  it('without notifyCustomer it does not notify, records declined (scoped)', async () => {
    const m = makeMocks({ tickets: [ticketRow({ status: 'in_progress' })] });
    await m.service.move(BIZ, ACTOR, 't-1', 'ready');
    expect(m.notifier.notifyReady).not.toHaveBeenCalled();
    expect(m.prisma.alterationTicket.updateMany).toHaveBeenCalledWith({
      where: { id: 't-1', businessId: BIZ },
      data: { notifyResult: 'declined' },
    });
  });

  it('a second ready (already notified) does not notify again', async () => {
    const m = makeMocks({
      tickets: [
        ticketRow({
          status: 'in_progress',
          notifyCustomer: true,
          notifiedAt: new Date(),
          notifyResult: 'sms',
        }),
      ],
    });
    await m.service.move(BIZ, ACTOR, 't-1', 'ready');
    expect(m.notifier.notifyReady).not.toHaveBeenCalled();
    expect(m.prisma.alterationTicket.updateMany).not.toHaveBeenCalled();
  });

  it('another business’s ticket is ALTERATION_NOT_FOUND', async () => {
    const m = makeMocks({ tickets: [ticketRow({ businessId: OTHER })] });
    expect(await codeOf(m.service.move(BIZ, ACTOR, 't-1', 'in_progress'))).toBe(
      'ALTERATION_NOT_FOUND',
    );
  });
});

// ── collect ─────────────────────────────────────────────────────────────
