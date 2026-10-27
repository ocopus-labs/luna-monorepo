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

import { randomBytes } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isCiphertextEnvelope } from 'src/lib/crypto/field-encryption';
import { sealMeasurements, sealNotes } from 'src/lib/alterations';
import { AlterationService, type AlterationActor } from './alteration.service';

/**
 * RX-49 alteration tickets. The contracts proved here:
 * - tenant scope: every read carries `businessId`; another business's order
 *   or ticket is invalid / not found, never read;
 * - the charge is never an amount from the request: a `line` charge must be
 *   a live SAC 9987/9988 catalog line of the same bill, a `separate` charge
 *   is a bill opened through `OrderService.createOrder` at the catalog price;
 * - a create is idempotent on its key: a retry or a lost race returns the
 *   first ticket and never opens or cancels a second charge bill;
 * - the ticket number is taken under an advisory lock inside the ticket's
 *   transaction; measurements and notes are stored sealed; the audit row has
 *   ids only;
 * - the ready notice goes after the move commits, only the first time;
 * - collection is refused while the charge bill owes money, and refused when
 *   the charge no longer stands (void) unless a manager waives it (audited);
 * - a cancelled ticket's separate bill is cancelled when unpaid, else
 *   reported as left open (audited).
 */

const BIZ = 'biz-A';
const OTHER = 'biz-B';
const KEY = 'key-0001';
const ACTOR: AlterationActor = {
  userId: 'u-1',
  name: 'Asha',
  role: 'staff',
  context: { ipAddress: '10.0.0.1' },
};
const MANAGER: AlterationActor = { ...ACTOR, userId: 'u-mgr', role: 'manager' };
const CUSTOMER = {
  id: 'c-1',
  businessId: BIZ,
  name: 'Priya Sharma',
  phone: '+919876543210',
  phoneLast4: '3210',
  status: 'active',
  mergedIntoId: null,
  erasedAt: null,
};

const savedKey = process.env.FIELD_ENCRYPTION_KEY;
beforeAll(() => {
  process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
});
afterAll(() => {
  if (savedKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
  else process.env.FIELD_ENCRYPTION_KEY = savedKey;
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { response?: { code?: string } }).response?.code ?? String(e);
  }
};
const errorOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { response?: any }).response;
  }
  return null;
};

/** A due date a few days ahead (valid in any time zone). */
const dueIn = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/**
 * `where` matches a row on every plain key, plus `{ not }` / `{ notIn }`;
 * other operator objects (`in`, …) are not modelled and match.
 */
const matches = (
  row: Record<string, unknown>,
  where: Record<string, unknown>,
) =>
  Object.entries(where ?? {}).every(([k, v]) => {
    if (v !== null && typeof v === 'object') {
      const op = v as { not?: unknown; notIn?: unknown[] };
      if ('not' in op) return row[k] !== op.not;
      if (Array.isArray(op.notIn)) return !op.notIn.includes(row[k]);
      return true;
    }
    return row[k] === v;
  });

const saleOrder = (o: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: BIZ,
  deletedAt: null,
  status: 'completed',
  customerId: 'c-1',
  orderNumber: 'ORD-1',
  invoiceNumber: 'INV2627/000001',
  balanceDue: '0',
  paymentStatus: 'paid',
  currency: 'INR',
  items: [
    {
      id: 'l-jeans',
      menuItemId: 'm-jeans',
      name: 'Slim jeans',
      status: 'pending',
      quantity: 1,
      totalPrice: 1999,
    },
    {
      id: 'l-hem',
      menuItemId: 'm-hem',
      name: 'Hemming',
      status: 'pending',
      quantity: 1,
      totalPrice: 105,
    },
    {
      id: 'l-shirt',
      menuItemId: 'm-shirt',
      name: 'Shirt',
      status: 'pending',
      quantity: 1,
      totalPrice: 999,
    },
    {
      id: 'l-gone',
      menuItemId: 'm-hem',
      name: 'Hemming',
      status: 'cancelled',
      quantity: 1,
      totalPrice: 105,
    },
  ],
  ...o,
});

/** The separate charge bill `o-charge` with its one service line. */
const chargeBill = (o: Record<string, unknown> = {}) =>
  saleOrder({
    id: 'o-charge',
    orderNumber: 'ORD-2',
    invoiceNumber: null,
    balanceDue: '0.00',
    paymentStatus: 'paid',
    items: [
      {
        id: 'l-charge-1',
        menuItemId: 'm-hem',
        name: 'Hemming',
        status: 'pending',
        quantity: 1,
        totalPrice: 105,
      },
    ],
    ...o,
  });

const CATALOG: Record<string, Record<string, unknown>> = {
  'm-jeans': {
    id: 'm-jeans',
    name: 'Slim jeans',
    taxCode: '6203',
    price: 1999,
  },
  'm-shirt': { id: 'm-shirt', name: 'Shirt', taxCode: '6205', price: 999 },
  'm-hem': {
    id: 'm-hem',
    name: 'Hemming',
    taxCode: '998822',
    price: 100,
    isAvailable: true,
  },
  'm-repair': {
    id: 'm-repair',
    name: 'Repair',
    taxCode: '9987',
    price: 250,
    isAvailable: true,
  },
  'm-off': {
    id: 'm-off',
    name: 'Off',
    taxCode: '998822',
    price: 80,
    isAvailable: false,
  },
};

const ticketRow = (o: Record<string, unknown> = {}) => ({
  id: 't-1',
  businessId: BIZ,
  ticketNumber: 7,
  status: 'received',
  orderId: 'o-1',
  orderItemId: 'l-jeans',
  itemName: 'Slim jeans',
  customerId: 'c-1',
  work: ['hem'],
  description: null,
  measurements: sealMeasurements([{ label: 'Inseam', value: '31 in' }]),
  notes: sealNotes('call before 6'),
  tailorUserId: null,
  tailorName: 'Ramesh',
  dueDate: new Date(`${dueIn(3)}T00:00:00Z`),
  chargeMode: null,
  chargeOrderId: null,
  chargeItemId: null,
  notifyCustomer: false,
  locale: null,
  idempotencyKey: null,
  readyAt: null,
  notifiedAt: null,
  notifyResult: null,
  collectedAt: null,
  cancelledAt: null,
  cancelReason: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...o,
});

/** A ticket charged on the separate bill `o-charge`. */
const separateTicket = (o: Record<string, unknown> = {}) =>
  ticketRow({
    chargeMode: 'separate',
    chargeOrderId: 'o-charge',
    chargeItemId: 'l-charge-1',
    ...o,
  });

function makeMocks(
  world: {
    orders?: Record<string, unknown>[];
    tickets?: Record<string, unknown>[];
    payments?: number;
    returned?: Record<string, number>;
    txUpdateCount?: number;
    createThrows?: unknown;
    /** The insert loses a race to another request with the same key. */
    raceWinner?: boolean;
    updateStatusThrows?: unknown;
  } = {},
) {
  const orders = world.orders ?? [saleOrder()];
  const tickets = world.tickets ?? [];
  const state = { inTx: false };
  const tx = {
    $executeRaw: jest.fn(async (..._a: any[]) => 1),
    $queryRaw: jest.fn(async (..._a: any[]) => [{ next: 42 }]),
    alterationTicket: {
      create: jest.fn(async ({ data }: any) => {
        if (world.raceWinner) {
          tickets.push(
            ticketRow({
              id: 't-race',
              ticketNumber: 41,
              idempotencyKey: data.idempotencyKey,
            }),
          );
          throw new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }
        if (world.createThrows) throw world.createThrows;
        return {
          id: 't-new',
          createdAt: new Date(),
          updatedAt: new Date(),
          readyAt: null,
          notifiedAt: null,
          notifyResult: null,
          collectedAt: null,
          cancelledAt: null,
          cancelReason: null,
          ...data,
        };
      }),
      updateMany: jest.fn(async (..._a: any[]) => ({
        count: world.txUpdateCount ?? 1,
      })),
    },
  };
  const prisma = {
    business: {
      findUnique: jest.fn(async (..._a: any[]) => ({
        timezone: 'Asia/Kolkata',
      })),
    },
    order: {
      findFirst: jest.fn(
        async ({ where }: any) => orders.find((o) => matches(o, where)) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        orders.filter(
          (o) =>
            o.businessId === where.businessId && where.id.in.includes(o.id),
        ),
      ),
    },
    customer: {
      findFirst: jest.fn(async ({ where }: any) =>
        matches(CUSTOMER, where) ? CUSTOMER : null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        where.businessId === CUSTOMER.businessId &&
        where.id.in.includes(CUSTOMER.id)
          ? [CUSTOMER]
          : [],
      ),
    },
    businessUser: {
      findFirst: jest.fn(async (..._a: any[]) => ({ id: 'bu-1' })),
      findMany: jest.fn(async (..._a: any[]) => []),
    },
    alterationTicket: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          tickets.find((t) => matches(t, where)) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        tickets.filter((t) => t.businessId === where.AND[0].businessId),
      ),
      groupBy: jest.fn(async (..._a: any[]) => []),
      count: jest.fn(async (..._a: any[]) => 0),
      updateMany: jest.fn(async (..._a: any[]) => ({ count: 1 })),
    },
    salesReturnLine: {
      groupBy: jest.fn(async ({ where }: any) =>
        (where.orderLineId.in as string[])
          .filter((id) => world.returned?.[id] !== undefined)
          .map((id) => ({
            orderLineId: id,
            _sum: { quantity: world.returned?.[id] ?? 0 },
          })),
      ),
    },
    payment: { count: jest.fn(async (..._a: any[]) => world.payments ?? 0) },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => {
      state.inTx = true;
      try {
        return await cb(tx);
      } finally {
        state.inTx = false;
      }
    }),
  };
  const menu = {
    getPricingMenu: jest.fn(async (_biz: string, ids: string[]) => ({
      items: ids.map((id) => CATALOG[id]).filter(Boolean),
    })),
  };
  const ordersSvc = {
    createOrder: jest.fn(async (..._a: any[]) => ({
      order: { id: 'o-charge', items: [{ id: 'l-charge-1' }] },
    })),
    updateOrderStatus: jest.fn(async (..._a: any[]) => {
      if (world.updateStatusThrows) throw world.updateStatusThrows;
      return {};
    }),
  };
  /** Each audit row with whether it was written inside the transaction. */
  const audits: { action: string; inTx: boolean; details: any }[] = [];
  const audit = {
    create: jest.fn(
      async (
        _b: string,
        _u: string,
        action: string,
        _e: string,
        _id: string,
        details: any,
      ) => {
        audits.push({ action, inTx: state.inTx, details });
        return {};
      },
    ),
  };
  const notifyInTx: boolean[] = [];
  const notifier = {
    notifyReady: jest.fn(async (..._a: any[]) => {
      notifyInTx.push(state.inTx);
      return 'sms';
    }),
  };
  const service = new AlterationService(
    prisma as any,
    menu as any,
    ordersSvc as any,
    audit as any,
    notifier as any,
  );
  return {
    service,
    prisma,
    tx,
    menu,
    ordersSvc,
    audit,
    audits,
    notifier,
    notifyInTx,
  };
}

const baseDto = (o: Record<string, unknown> = {}) =>
  ({
    idempotencyKey: KEY,
    orderId: 'o-1',
    orderItemId: 'l-jeans',
    work: ['hem'],
    measurements: [{ label: 'Inseam', value: '31 in' }],
    notes: 'call before 6',
    tailorName: 'Ramesh',
    dueDate: dueIn(3),
    ...o,
  }) as any;

// ── create ──────────────────────────────────────────────────────────────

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
    expect(
      await codeOf(
        m.service.create(
          BIZ,
          ACTOR,
          baseDto({ charge: { mode: 'line', orderItemId: lineId } }),
        ),
      ),
    ).toBe('ALTERATION_CHARGE_INVALID');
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
    expect(
      await codeOf(
        m.service.create(
          BIZ,
          ACTOR,
          baseDto({ charge: { mode: 'separate', menuItemId: id } }),
        ),
      ),
    ).toBe('ALTERATION_CHARGE_INVALID');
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
