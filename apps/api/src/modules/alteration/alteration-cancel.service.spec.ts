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

import { ConflictException } from '@nestjs/common';
import {
  BIZ,
  ACTOR,
  codeOf,
  ticketRow,
  separateTicket,
  makeMocks,
  useFieldEncryptionKey,
} from '../../../test/helpers/fake-alteration-env';

/**
 * RX-49 cancelling a ticket: a separate bill is cancelled when unpaid, else
 * reported as left open (audited); a line charge never cancels the sale.
 */

useFieldEncryptionKey();

describe('cancel', () => {
  it('scrubs phone numbers and emails from the reason', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    await m.service.cancel(
      BIZ,
      ACTOR,
      't-1',
      ' Customer called from +91 98765 43210, mail priya@example.com ',
    );
    const why =
      m.tx.alterationTicket.updateMany.mock.calls[0][0].data.cancelReason;
    expect(why).not.toMatch(/98765|43210/);
    expect(why).not.toContain('priya@example.com');
    expect(why).toContain('Customer called');
  });

  it('cancels an unpaid separate charge bill', async () => {
    const m = makeMocks({ tickets: [separateTicket()], payments: 0 });
    const res = await m.service.cancel(BIZ, ACTOR, 't-1', 'changed mind');
    expect(res.chargeBillLeftOpen).toBe(false);
    expect(m.prisma.payment.count.mock.calls[0][0].where).toEqual({
      businessId: BIZ,
      orderId: 'o-charge',
      status: { notIn: ['failed', 'cancelled'] },
    });
    expect(m.ordersSvc.updateOrderStatus).toHaveBeenCalledWith(
      BIZ,
      'o-charge',
      'u-1',
      expect.objectContaining({ status: 'cancelled' }),
      expect.anything(),
    );
    expect(m.audits.map((a) => a.action)).toEqual(['alteration.cancelled']);
  });

  it('leaves a paid separate charge bill and reports it (audited)', async () => {
    const m = makeMocks({ tickets: [separateTicket()], payments: 1 });
    const res = await m.service.cancel(BIZ, ACTOR, 't-1', 'changed mind');
    expect(m.ordersSvc.updateOrderStatus).not.toHaveBeenCalled();
    expect(res.chargeBillLeftOpen).toBe(true);
    expect(m.audits.map((a) => [a.action, a.inTx])).toEqual([
      ['alteration.cancelled', true],
      ['alteration.charge_bill_left_open', false],
    ]);
  });

  it('a refused bill cancel (REFUND_REQUIRED) keeps the ticket cancelled and reports the bill', async () => {
    const m = makeMocks({
      tickets: [separateTicket()],
      payments: 0,
      updateStatusThrows: new ConflictException({
        code: 'REFUND_REQUIRED',
        message: 'refund first',
      }),
    });
    const res = await m.service.cancel(BIZ, ACTOR, 't-1', 'changed mind');
    expect(m.tx.alterationTicket.updateMany.mock.calls[0][0].data.status).toBe(
      'cancelled',
    );
    expect(res.chargeBillLeftOpen).toBe(true);
    expect(res.ticket.id).toBe('t-1');
    expect(m.audits.map((a) => [a.action, a.inTx])).toEqual([
      ['alteration.cancelled', true],
      ['alteration.charge_bill_left_open', false],
    ]);
    expect(m.audits[1].details).toEqual({
      ticketNumber: 7,
      chargeOrderId: 'o-charge',
    });
  });

  it('never cancels the sale itself for a line charge', async () => {
    const m = makeMocks({
      tickets: [
        ticketRow({
          chargeMode: 'line',
          chargeOrderId: 'o-1',
          chargeItemId: 'l-hem',
        }),
      ],
    });
    const res = await m.service.cancel(BIZ, ACTOR, 't-1', 'changed mind');
    expect(m.ordersSvc.updateOrderStatus).not.toHaveBeenCalled();
    expect(res.chargeBillLeftOpen).toBe(false);
  });

  it('a closed ticket cannot be cancelled', async () => {
    const m = makeMocks({ tickets: [ticketRow({ status: 'collected' })] });
    expect(await codeOf(m.service.cancel(BIZ, ACTOR, 't-1', 'x'))).toBe(
      'ALTERATION_STATUS_INVALID',
    );
  });
});

// ── get / list ──────────────────────────────────────────────────────────
