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

import { isCiphertextEnvelope } from 'src/lib/crypto/field-encryption';
import {
  BIZ,
  OTHER,
  KEY,
  ACTOR,
  codeOf,
  dueIn,
  saleOrder,
  chargeBill,
  ticketRow,
  separateTicket,
  baseDto,
  makeMocks,
  useFieldEncryptionKey,
} from '../../../test/helpers/fake-alteration-env';

/**
 * RX-49 taking a garment in: the garment line and tenant scope, the
 * idempotency key (a retry or a lost race returns the first ticket), and
 * the write (number under the advisory lock in the transaction, sealed
 * measurements and notes, ids-only audit row).
 */

useFieldEncryptionKey();

describe('create: the garment line and tenant scope', () => {
  it('reads the order scoped by businessId', async () => {
    const m = makeMocks();
    await m.service.create(BIZ, ACTOR, baseDto());
    expect(m.prisma.order.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'o-1',
      businessId: BIZ,
      deletedAt: null,
    });
    for (const call of m.prisma.customer.findFirst.mock.calls) {
      expect(call[0].where.businessId).toBe(BIZ);
    }
  });

  it('an order of another business is ALTERATION_LINE_INVALID', async () => {
    const m = makeMocks({ orders: [saleOrder({ businessId: OTHER })] });
    expect(await codeOf(m.service.create(BIZ, ACTOR, baseDto()))).toBe(
      'ALTERATION_LINE_INVALID',
    );
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'refunded'])(
    'a %s order is refused',
    async (status) => {
      const m = makeMocks({ orders: [saleOrder({ status })] });
      expect(await codeOf(m.service.create(BIZ, ACTOR, baseDto()))).toBe(
        'ALTERATION_LINE_INVALID',
      );
    },
  );

  it('a missing or cancelled garment line is refused', async () => {
    const m = makeMocks();
    expect(
      await codeOf(
        m.service.create(BIZ, ACTOR, baseDto({ orderItemId: 'nope' })),
      ),
    ).toBe('ALTERATION_LINE_INVALID');
    expect(
      await codeOf(
        m.service.create(BIZ, ACTOR, baseDto({ orderItemId: 'l-gone' })),
      ),
    ).toBe('ALTERATION_LINE_INVALID');
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('notifyCustomer without a customer is ALTERATION_INVALID', async () => {
    const m = makeMocks({ orders: [saleOrder({ customerId: null })] });
    expect(
      await codeOf(
        m.service.create(BIZ, ACTOR, baseDto({ notifyCustomer: true })),
      ),
    ).toBe('ALTERATION_INVALID');
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('create: idempotency', () => {
  it('a retry with the same key returns the existing ticket and writes nothing', async () => {
    const m = makeMocks({
      orders: [saleOrder(), chargeBill()],
      tickets: [separateTicket({ id: 't-first', idempotencyKey: KEY })],
    });
    const t = await m.service.create(
      BIZ,
      ACTOR,
      baseDto({ charge: { mode: 'separate', menuItemId: 'm-hem' } }),
    );
    expect(t.id).toBe('t-first');
    expect(m.prisma.alterationTicket.findFirst.mock.calls[0][0].where).toEqual({
      businessId: BIZ,
      idempotencyKey: KEY,
    });
    expect(m.ordersSvc.createOrder).not.toHaveBeenCalled();
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
    expect(m.audit.create).not.toHaveBeenCalled();
    expect(m.prisma.order.findFirst).not.toHaveBeenCalled();
  });

  it('another business’s ticket with the same key is not a replay', async () => {
    const m = makeMocks({
      tickets: [
        ticketRow({ id: 't-foreign', businessId: OTHER, idempotencyKey: KEY }),
      ],
    });
    const t = await m.service.create(BIZ, ACTOR, baseDto());
    expect(t.id).toBe('t-new');
    expect(m.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('the insert stores the key; a separate bill is opened with alteration:<key>', async () => {
    const m = makeMocks();
    await m.service.create(
      BIZ,
      ACTOR,
      baseDto({ charge: { mode: 'separate', menuItemId: 'm-hem' } }),
    );
    expect(
      m.tx.alterationTicket.create.mock.calls[0][0].data.idempotencyKey,
    ).toBe(KEY);
    expect(m.ordersSvc.createOrder.mock.calls[0][3].idempotencyKey).toBe(
      `alteration:${KEY}`,
    );
  });

  it('a lost race (P2002, the key’s ticket now exists) returns it and leaves the shared bill alone', async () => {
    const m = makeMocks({ raceWinner: true });
    const t = await m.service.create(
      BIZ,
      ACTOR,
      baseDto({ charge: { mode: 'separate', menuItemId: 'm-hem' } }),
    );
    expect(t.id).toBe('t-race');
    expect(m.ordersSvc.updateOrderStatus).not.toHaveBeenCalled();
    expect(m.prisma.payment.count).not.toHaveBeenCalled();
  });
});

describe('create: the write', () => {
  it('takes the number under pg_advisory_xact_lock inside the transaction, lock before max+1', async () => {
    const m = makeMocks();
    const t = await m.service.create(BIZ, ACTOR, baseDto());
    expect(m.prisma.$transaction).toHaveBeenCalledTimes(1);
    const [strings, ...values] = m.tx.$executeRaw.mock.calls[0];
    expect((strings as string[]).join('?')).toContain('pg_advisory_xact_lock');
    expect(values).toContain(`alteration:${BIZ}`);
    expect(m.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      m.tx.$queryRaw.mock.invocationCallOrder[0],
    );
    expect(m.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      m.tx.alterationTicket.create.mock.invocationCallOrder[0],
    );
    const [qStrings, ...qValues] = m.tx.$queryRaw.mock.calls[0];
    expect((qStrings as string[]).join('?')).toMatch(/max\("ticket_number"\)/);
    expect(qValues).toEqual([BIZ]);
    expect(
      m.tx.alterationTicket.create.mock.calls[0][0].data.ticketNumber,
    ).toBe(42);
    expect(t.number).toBe('ALT-0042');
  });

  it('stores sealed measurements/notes, the tailor, due date and the order’s customer', async () => {
    const m = makeMocks();
    const due = dueIn(3);
    const t = await m.service.create(BIZ, ACTOR, baseDto({ dueDate: due }));
    const data = m.tx.alterationTicket.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      businessId: BIZ,
      orderId: 'o-1',
      orderItemId: 'l-jeans',
      itemName: 'Slim jeans',
      customerId: 'c-1',
      work: ['hem'],
      tailorUserId: null,
      tailorName: 'Ramesh',
      status: 'received',
      chargeMode: null,
      createdBy: 'u-1',
    });
    expect(data.dueDate).toEqual(new Date(`${due}T00:00:00Z`));
    expect(isCiphertextEnvelope(data.measurements)).toBe(true);
    expect(data.measurements).not.toContain('Inseam');
    expect(isCiphertextEnvelope(data.notes)).toBe(true);
    expect(data.notes).not.toContain('call before');
    // The response opens them again.
    expect(t.measurements).toEqual([{ label: 'Inseam', value: '31 in' }]);
    expect(t.notes).toBe('call before 6');
  });

  it('the audit row is written in the transaction with ids only', async () => {
    const m = makeMocks();
    await m.service.create(BIZ, ACTOR, baseDto());
    expect(m.audit.create).toHaveBeenCalledTimes(1);
    const [biz, userId, action, entity, entityId, details] =
      m.audit.create.mock.calls[0];
    expect([biz, userId, action, entity, entityId]).toEqual([
      BIZ,
      'u-1',
      'alteration.created',
      'alteration_ticket',
      't-new',
    ]);
    expect(m.audits[0].inTx).toBe(true);
    expect(Object.keys(details).sort()).toEqual(
      [
        'chargeMode',
        'chargeOrderId',
        'customerId',
        'dueDate',
        'orderId',
        'orderItemId',
        'ticketNumber',
      ].sort(),
    );
    const s = JSON.stringify(details);
    for (const pii of [
      'Priya',
      '9876543210',
      '3210',
      'Inseam',
      '31 in',
      'call before',
      'Ramesh',
    ]) {
      expect(s).not.toContain(pii);
    }
  });
});
