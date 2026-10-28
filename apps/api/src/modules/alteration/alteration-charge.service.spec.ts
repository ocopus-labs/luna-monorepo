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

import { Prisma } from '@prisma/client';
import {
  BIZ,
  KEY,
  ACTOR,
  codeOf,
  ticketRow,
  baseDto,
  makeMocks,
  useFieldEncryptionKey,
} from '../../../test/helpers/fake-alteration-env';

/**
 * RX-49 the charge is never an amount from the request: a `line` charge
 * must be a live SAC 9987/9988 catalog line of the same bill, a `separate`
 * charge is a bill opened through `OrderService.createOrder` at the
 * catalog price (and cancelled again when the ticket fails).
 */

useFieldEncryptionKey();

/** The error code of a create with this charge. */
const chargeCode = (m: ReturnType<typeof makeMocks>, charge: object) =>
  codeOf(m.service.create(BIZ, ACTOR, baseDto({ charge })));

describe('create: line charge', () => {
  it('a live SAC 9988 line of the same bill is stored as chargeMode line', async () => {
    const m = makeMocks();
    const dto = baseDto({
      charge: { mode: 'line', orderItemId: 'l-hem', amount: 1 },
    });
    await m.service.create(BIZ, ACTOR, dto);
    expect(m.menu.getPricingMenu).toHaveBeenCalledWith(BIZ, ['m-hem']);
    const data = m.tx.alterationTicket.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      chargeMode: 'line',
      chargeOrderId: 'o-1',
      chargeItemId: 'l-hem',
    });
    // No amount is stored or used anywhere.
    expect(JSON.stringify(data)).not.toMatch(/amount/i);
    expect(m.ordersSvc.createOrder).not.toHaveBeenCalled();
    // The "already used" check is scoped by business and ignores cancelled tickets.
    const takenCall = m.prisma.alterationTicket.findFirst.mock.calls.find(
      (c: any[]) => c[0].where.chargeItemId,
    );
    expect(takenCall[0].where).toEqual({
      businessId: BIZ,
      chargeOrderId: 'o-1',
      chargeItemId: 'l-hem',
      status: { not: 'cancelled' },
    });
  });

  it.each([
    ['the garment line itself', 'l-jeans'],
    ['a goods (HSN 6205) line', 'l-shirt'],
    ['a cancelled service line', 'l-gone'],
    ['a line not on the bill', 'l-nope'],
  ])('%s is ALTERATION_CHARGE_INVALID', async (_label, lineId) => {
    const m = makeMocks();
    expect(await chargeCode(m, { mode: 'line', orderItemId: lineId })).toBe(
      'ALTERATION_CHARGE_INVALID',
    );
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a line already paying for another open ticket is ALTERATION_CHARGE_INVALID', async () => {
    const m = makeMocks({
      tickets: [
        ticketRow({
          id: 't-old',
          chargeOrderId: 'o-1',
          chargeItemId: 'l-hem',
          chargeMode: 'line',
        }),
      ],
    });
    expect(
      await codeOf(
        m.service.create(
          BIZ,
          ACTOR,
          baseDto({ charge: { mode: 'line', orderItemId: 'l-hem' } }),
        ),
      ),
    ).toBe('ALTERATION_CHARGE_INVALID');
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a cancelled ticket frees its line for a new ticket', async () => {
    const m = makeMocks({
      tickets: [
        ticketRow({
          id: 't-old',
          status: 'cancelled',
          chargeOrderId: 'o-1',
          chargeItemId: 'l-hem',
          chargeMode: 'line',
        }),
      ],
    });
    await m.service.create(
      BIZ,
      ACTOR,
      baseDto({ charge: { mode: 'line', orderItemId: 'l-hem' } }),
    );
    expect(
      m.tx.alterationTicket.create.mock.calls[0][0].data.chargeItemId,
    ).toBe('l-hem');
  });

  it('a unique-index race (P2002, no ticket under the key) is ALTERATION_CHARGE_INVALID', async () => {
    const m = makeMocks({
      createThrows: new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    });
    expect(
      await codeOf(
        m.service.create(
          BIZ,
          ACTOR,
          baseDto({ charge: { mode: 'line', orderItemId: 'l-hem' } }),
        ),
      ),
    ).toBe('ALTERATION_CHARGE_INVALID');
  });
});

describe('create: separate charge', () => {
  it('a retry whose keyed bill was cancelled (an earlier failed attempt) opens the next keyed bill, never a void one', async () => {
    const m = makeMocks();
    m.ordersSvc.createOrder
      .mockResolvedValueOnce({
        order: {
          id: 'o-old',
          status: 'cancelled',
          items: [{ id: 'l-old', menuItemId: 'm-hem' }],
        },
      } as never)
      .mockResolvedValueOnce({
        order: {
          id: 'o-new',
          status: 'active',
          items: [{ id: 'l-new', menuItemId: 'm-hem' }],
        },
      } as never);
    await m.service.create(
      BIZ,
      ACTOR,
      baseDto({ charge: { mode: 'separate', menuItemId: 'm-hem' } }),
    );
    expect(
      m.ordersSvc.createOrder.mock.calls.map((c: any[]) => c[3].idempotencyKey),
    ).toEqual([`alteration:${KEY}`, `alteration:${KEY}:1`]);
    expect(m.tx.alterationTicket.create.mock.calls[0][0].data).toMatchObject({
      chargeOrderId: 'o-new',
      chargeItemId: 'l-new',
    });
  });

  it('opens a counter bill at the catalog price and stores its id + first line', async () => {
    const m = makeMocks();
    const dto = baseDto({
      charge: {
        mode: 'separate',
        menuItemId: 'm-hem',
        basePrice: 1,
        amount: 1,
      },
    });
    await m.service.create(BIZ, ACTOR, dto);
    expect(m.ordersSvc.createOrder).toHaveBeenCalledTimes(1);
    const [biz, userId, name, body] = m.ordersSvc.createOrder.mock.calls[0];
    expect([biz, userId, name]).toEqual([BIZ, 'u-1', 'Asha']);
    expect(body).toEqual({
      orderType: 'counter',
      idempotencyKey: `alteration:${KEY}`,
      customerId: 'c-1',
      items: [
        { menuItemId: 'm-hem', name: 'Hemming', quantity: 1, basePrice: 100 },
      ],
    });
    const data = m.tx.alterationTicket.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      chargeMode: 'separate',
      chargeOrderId: 'o-charge',
      chargeItemId: 'l-charge-1',
    });
    // The bill is opened before (outside) the ticket's transaction.
    expect(m.ordersSvc.createOrder.mock.invocationCallOrder[0]).toBeLessThan(
      m.prisma.$transaction.mock.invocationCallOrder[0],
    );
  });

  it('accepts a SAC 9987 repair item', async () => {
    const m = makeMocks();
    await m.service.create(
      BIZ,
      ACTOR,
      baseDto({ charge: { mode: 'separate', menuItemId: 'm-repair' } }),
    );
    expect(m.ordersSvc.createOrder.mock.calls[0][3].items[0].basePrice).toBe(
      250,
    );
  });

  it.each([
    ['a goods item', 'm-jeans'],
    ['an unavailable service', 'm-off'],
    ['an unknown item', 'm-nope'],
  ])('%s is ALTERATION_CHARGE_INVALID and opens no bill', async (_l, id) => {
    const m = makeMocks();
    expect(await chargeCode(m, { mode: 'separate', menuItemId: id })).toBe(
      'ALTERATION_CHARGE_INVALID',
    );
    expect(m.ordersSvc.createOrder).not.toHaveBeenCalled();
  });

  it('cancels the new unpaid bill when the ticket transaction fails', async () => {
    const boom = new Error('db down');
    const m = makeMocks({ createThrows: boom, payments: 0 });
    await expect(
      m.service.create(
        BIZ,
        ACTOR,
        baseDto({ charge: { mode: 'separate', menuItemId: 'm-hem' } }),
      ),
    ).rejects.toBe(boom);
    expect(m.prisma.payment.count).toHaveBeenCalledWith({
      where: {
        businessId: BIZ,
        orderId: 'o-charge',
        status: { notIn: ['failed', 'cancelled'] },
      },
    });
    expect(m.ordersSvc.updateOrderStatus).toHaveBeenCalledWith(
      BIZ,
      'o-charge',
      'u-1',
      expect.objectContaining({ status: 'cancelled' }),
      expect.anything(),
    );
  });

  it('leaves the bill alone when it already has a payment', async () => {
    const m = makeMocks({ createThrows: new Error('x'), payments: 1 });
    await expect(
      m.service.create(
        BIZ,
        ACTOR,
        baseDto({ charge: { mode: 'separate', menuItemId: 'm-hem' } }),
      ),
    ).rejects.toThrow('x');
    expect(m.ordersSvc.updateOrderStatus).not.toHaveBeenCalled();
  });
});

// ── move ────────────────────────────────────────────────────────────────
