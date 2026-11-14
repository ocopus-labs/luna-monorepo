/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- jest mock args are untyped */
// CH-10: the OrderService the KOT, receipt and query characterisation specs
// (src/modules/order/order-*-ch10.characterization.spec.ts) run on: a
// hand-built prisma whose reads return the rows a test seeds, with every
// call recorded, plus stub lifecycle hooks and print service. Each spec
// still declares its own jest.mock header (hoisted per file).
import { Logger } from '@nestjs/common';
import { OrderService } from 'src/modules/order/order.service';

export type Row = Record<string, any>;

export const BIZ = 'b-1';
export const AT = new Date('2026-10-20T06:30:00.000Z');

export const line = (id: string, extra: Row = {}): Row => ({
  id,
  menuItemId: `m-${id}`,
  name: `Line ${id}`,
  quantity: 1,
  basePrice: 100,
  totalPrice: 100,
  taxRate: 5,
  status: 'pending',
  categoryId: 'c-hot',
  ...extra,
});

export const orderRow = (over: Row = {}): Row => ({
  id: 'o-1',
  businessId: BIZ,
  orderNumber: 'ORD-1',
  dailyNumber: 7,
  tableNumber: 'T4',
  staffName: 'Asha',
  orderType: 'dine_in',
  orderSource: 'pos',
  channel: null,
  externalOrderId: null,
  status: 'active',
  paymentStatus: 'pending',
  invoiceNumber: null,
  invoicedAt: null,
  suppliedAt: null,
  irn: null,
  einvoiceStatus: null,
  taxRegime: 'regular',
  salesStaffId: null,
  tableId: null,
  staffId: null,
  items: [line('a'), line('b')],
  pricing: { subtotal: 200, taxAmount: 10, discountAmount: 0, total: 210 },
  auditTrail: [],
  timestamps: {},
  createdAt: AT,
  deletedAt: null,
  ...over,
});

/** A prisma stand-in: each model's methods are jest mocks over seeded rows. */
export function fakePrisma(seed: Row = {}) {
  const orders: Row[] = seed.orders ?? [orderRow()];
  const byWhere = (where: Row = {}) =>
    orders.find(
      (o) =>
        (where.id === undefined || o.id === where.id) &&
        (where.orderNumber === undefined ||
          o.orderNumber === where.orderNumber),
    ) ?? null;
  const prisma: Row = {
    order: {
      findFirst: jest.fn(({ where }: Row) =>
        Promise.resolve(seed.orderRead ?? byWhere(where)),
      ),
      findMany: jest.fn(() => Promise.resolve(seed.list ?? orders)),
      count: jest.fn(() => Promise.resolve(seed.count ?? orders.length)),
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
    // CQ-26: the receipt's points line (none earned in these bills).
    loyaltyTransaction: { findMany: jest.fn(() => Promise.resolve([])) },
    payment: {
      findMany: jest.fn(() => Promise.resolve(seed.payments ?? [])),
    },
    table: {
      findMany: jest.fn(() => Promise.resolve(seed.tables ?? [])),
      findFirst: jest.fn(() => Promise.resolve(seed.table ?? null)),
    },
    user: {
      findMany: jest.fn(() => Promise.resolve(seed.users ?? [])),
    },
    businessUser: {
      findMany: jest.fn(() => Promise.resolve(seed.members ?? [])),
    },
    business: {
      findUnique: jest.fn(() => Promise.resolve(seed.business ?? null)),
    },
    kitchenStation: {
      findFirst: jest.fn(() => Promise.resolve(seed.station ?? null)),
    },
    delivery: {
      findFirst: jest.fn(() => Promise.resolve(seed.delivery ?? null)),
    },
    auditLog: { create: jest.fn(() => Promise.resolve({})) },
    $queryRaw: jest.fn(() => Promise.resolve(seed.raw ?? [{}])),
    $queryRawUnsafe: jest.fn(() =>
      Promise.resolve(seed.locked === false ? [] : [{ id: 'o-1' }]),
    ),
  };
  prisma.$transaction = jest.fn((fn: (tx: Row) => unknown) => fn(prisma));
  return prisma;
}

export interface Ch10Stubs {
  kotExtras?: Row;
}

/** The service over `prisma`, with stub hooks and a recording printer. */
export function ch10Service(prisma: Row, stubs: Ch10Stubs = {}) {
  const lifecycle = {
    kotExtras: jest.fn(() => Promise.resolve(stubs.kotExtras ?? {})),
    onSettle: jest.fn(() => Promise.resolve()),
  };
  const printService = {
    generateReceipt: jest.fn(() => new Uint8Array([27, 64])),
  };
  const service = new OrderService(
    prisma as never,
    { emitOrderUpdated: jest.fn() } as never,
    {} as never,
    lifecycle as never,
    {} as never,
    { getSettings: jest.fn() } as never,
    {} as never,
    {} as never,
    { emit: jest.fn() } as never,
    printService as never,
  );
  return { service, lifecycle, printService };
}

/** The receipt data the printer was handed, as JSON (key order included). */
export function printedJson(printService: Row): string {
  return JSON.stringify(printService.generateReceipt.mock.calls[0][0], null, 1);
}

export function muteLoggers(): void {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
}
