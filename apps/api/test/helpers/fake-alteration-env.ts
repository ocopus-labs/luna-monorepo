/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { sealMeasurements, sealNotes } from 'src/lib/alterations';
import {
  AlterationService,
  type AlterationActor,
} from '../../src/modules/alteration/alteration.service';

/**
 * RX-49 test world for `AlterationService` specs (CS-1b split the one spec
 * file into focused ones that share this). Each spec file still declares its
 * own `jest.mock(...)` calls (they are hoisted per file).
 */

export const BIZ = 'biz-A';
export const OTHER = 'biz-B';
export const KEY = 'key-0001';
export const ACTOR: AlterationActor = {
  userId: 'u-1',
  name: 'Asha',
  role: 'staff',
  context: { ipAddress: '10.0.0.1' },
};
export const MANAGER: AlterationActor = {
  ...ACTOR,
  userId: 'u-mgr',
  role: 'manager',
};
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

/** A field key for the sealed measurements and notes, restored afterwards. */
export function useFieldEncryptionKey(): void {
  const savedKey = process.env.FIELD_ENCRYPTION_KEY;
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
  });
  afterAll(() => {
    if (savedKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = savedKey;
  });
}

export const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { response?: { code?: string } }).response?.code ?? String(e);
  }
};

export const errorOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { response?: any }).response;
  }
  return null;
};

/** A due date a few days ahead (valid in any time zone). */
export const dueIn = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** `{ not }` / `{ notIn }` against a value; other operators match. */
function matchesOperator(
  value: unknown,
  op: { not?: unknown; notIn?: unknown[] },
) {
  if ('not' in op) return value !== op.not;
  if (Array.isArray(op.notIn)) return !op.notIn.includes(value);
  return true;
}

/**
 * `where` matches a row on every plain key, plus `{ not }` / `{ notIn }`;
 * other operator objects (`in`, …) are not modelled and match.
 */
const matches = (
  row: Record<string, unknown>,
  where: Record<string, unknown>,
) =>
  Object.entries(where ?? {}).every(([k, v]) =>
    v !== null && typeof v === 'object'
      ? matchesOperator(row[k], v as { not?: unknown; notIn?: unknown[] })
      : row[k] === v,
  );

const line = (
  id: string,
  menuItemId: string,
  name: string,
  totalPrice: number,
) => ({
  id,
  menuItemId,
  name,
  status: 'pending',
  quantity: 1,
  totalPrice,
});

export const saleOrder = (o: Record<string, unknown> = {}) => ({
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
    line('l-jeans', 'm-jeans', 'Slim jeans', 1999),
    line('l-hem', 'm-hem', 'Hemming', 105),
    line('l-shirt', 'm-shirt', 'Shirt', 999),
    { ...line('l-gone', 'm-hem', 'Hemming', 105), status: 'cancelled' },
  ],
  ...o,
});

/** The separate charge bill `o-charge` with its one service line. */
export const chargeBill = (o: Record<string, unknown> = {}) =>
  saleOrder({
    id: 'o-charge',
    orderNumber: 'ORD-2',
    invoiceNumber: null,
    balanceDue: '0.00',
    paymentStatus: 'paid',
    items: [line('l-charge-1', 'm-hem', 'Hemming', 105)],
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

export const ticketRow = (o: Record<string, unknown> = {}) => ({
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
export const separateTicket = (o: Record<string, unknown> = {}) =>
  ticketRow({
    chargeMode: 'separate',
    chargeOrderId: 'o-charge',
    chargeItemId: 'l-charge-1',
    ...o,
  });

export const baseDto = (o: Record<string, unknown> = {}) =>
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

export interface World {
  orders?: Record<string, unknown>[];
  tickets?: Record<string, unknown>[];
  payments?: number;
  returned?: Record<string, number>;
  txUpdateCount?: number;
  createThrows?: unknown;
  /** The insert loses a race to another request with the same key. */
  raceWinner?: boolean;
  updateStatusThrows?: unknown;
}

/** What the mocks share: the rows and whether a transaction is open. */
interface Shared {
  world: World;
  orders: Record<string, unknown>[];
  tickets: Record<string, unknown>[];
  state: { inTx: boolean };
}

function insertedTicket(data: any) {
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
}

/** The insert: loses a race, throws, or returns the new row. */
function createTicket({ world, tickets }: Shared, data: any) {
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
  return insertedTicket(data);
}

function txMock(shared: Shared) {
  return {
    $executeRaw: jest.fn(async (..._a: any[]) => 1),
    $queryRaw: jest.fn(async (..._a: any[]) => [{ next: 42 }]),
    alterationTicket: {
      create: jest.fn(async ({ data }: any) => createTicket(shared, data)),
      updateMany: jest.fn(async (..._a: any[]) => ({
        count: shared.world.txUpdateCount ?? 1,
      })),
    },
  };
}

function orderMock({ orders }: Shared) {
  return {
    findFirst: jest.fn(
      async ({ where }: any) => orders.find((o) => matches(o, where)) ?? null,
    ),
    findMany: jest.fn(async ({ where }: any) =>
      orders.filter(
        (o) => o.businessId === where.businessId && where.id.in.includes(o.id),
      ),
    ),
  };
}

function customerMock() {
  return {
    findFirst: jest.fn(async ({ where }: any) =>
      matches(CUSTOMER, where) ? CUSTOMER : null,
    ),
    findMany: jest.fn(async ({ where }: any) =>
      where.businessId === CUSTOMER.businessId &&
      where.id.in.includes(CUSTOMER.id)
        ? [CUSTOMER]
        : [],
    ),
  };
}

function ticketMock({ tickets }: Shared) {
  return {
    findFirst: jest.fn(
      async ({ where }: any) => tickets.find((t) => matches(t, where)) ?? null,
    ),
    findMany: jest.fn(async ({ where }: any) =>
      tickets.filter((t) => t.businessId === where.AND[0].businessId),
    ),
    groupBy: jest.fn(async (..._a: any[]) => []),
    count: jest.fn(async (..._a: any[]) => 0),
    updateMany: jest.fn(async (..._a: any[]) => ({ count: 1 })),
  };
}

function returnLineMock({ world }: Shared) {
  return {
    groupBy: jest.fn(async ({ where }: any) =>
      (where.orderLineId.in as string[])
        .filter((id) => world.returned?.[id] !== undefined)
        .map((id) => ({
          orderLineId: id,
          _sum: { quantity: world.returned?.[id] ?? 0 },
        })),
    ),
  };
}

function prismaMock(shared: Shared, tx: ReturnType<typeof txMock>) {
  return {
    business: {
      findUnique: jest.fn(async (..._a: any[]) => ({
        timezone: 'Asia/Kolkata',
      })),
    },
    order: orderMock(shared),
    customer: customerMock(),
    businessUser: {
      findFirst: jest.fn(async (..._a: any[]) => ({ id: 'bu-1' })),
      findMany: jest.fn(async (..._a: any[]) => []),
    },
    alterationTicket: ticketMock(shared),
    salesReturnLine: returnLineMock(shared),
    payment: {
      count: jest.fn(async (..._a: any[]) => shared.world.payments ?? 0),
    },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => {
      shared.state.inTx = true;
      try {
        return await cb(tx);
      } finally {
        shared.state.inTx = false;
      }
    }),
  };
}

function ordersServiceMock({ world }: Shared) {
  return {
    createOrder: jest.fn(async (..._a: any[]) => ({
      order: { id: 'o-charge', items: [{ id: 'l-charge-1' }] },
    })),
    updateOrderStatus: jest.fn(async (..._a: any[]) => {
      if (world.updateStatusThrows) throw world.updateStatusThrows;
      return {};
    }),
  };
}

/** Each audit row with whether it was written inside the transaction. */
function auditMock({ state }: Shared) {
  const audits: { action: string; inTx: boolean; details: any }[] = [];
  const audit = {
    create: jest.fn(async (...args: any[]) => {
      const [, , action, , , details] = args;
      audits.push({ action, inTx: state.inTx, details });
      return {};
    }),
  };
  return { audit, audits };
}

function notifierMock({ state }: Shared) {
  const notifyInTx: boolean[] = [];
  const notifier = {
    notifyReady: jest.fn(async (..._a: any[]) => {
      notifyInTx.push(state.inTx);
      return 'sms';
    }),
  };
  return { notifier, notifyInTx };
}

export function makeMocks(world: World = {}) {
  const shared: Shared = {
    world,
    orders: world.orders ?? [saleOrder()],
    tickets: world.tickets ?? [],
    state: { inTx: false },
  };
  const tx = txMock(shared);
  const prisma = prismaMock(shared, tx);
  const menu = {
    getPricingMenu: jest.fn(async (_biz: string, ids: string[]) => ({
      items: ids.map((id) => CATALOG[id]).filter(Boolean),
    })),
  };
  const ordersSvc = ordersServiceMock(shared);
  const { audit, audits } = auditMock(shared);
  const { notifier, notifyInTx } = notifierMock(shared);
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
