/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access -- the fake db client is untyped */
/**
 * CH-13: shared fixtures for the split / self-report / UPI / reads
 * characterisation specs. A business with GST invoicing, an open order and
 * the real `PaymentService` over the in-memory money db (`fake-money-db`),
 * plus the few models that db doesn't carry (devices, staff shifts, receipt
 * allocations), a drawer stub and a recording event emitter.
 */
import { PaymentService } from 'src/modules/payment/payment.service';
import { createFakeMoneyDb, type FakeMoneyDb } from './fake-money-db';

type Row = Record<string, unknown>;

export const OPS_BUSINESS = {
  id: 'r-1',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  settings: {
    tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 4 },
  },
};

/** An open, unpaid order of 100 (no tax), customer c-1. */
export function opsOrder(overrides: Row = {}): Row {
  return {
    id: 'o-1',
    businessId: 'r-1',
    orderNumber: 'ORD-1',
    paymentStatus: 'pending',
    status: 'active',
    balanceDue: 100,
    invoiceNumber: null,
    customerId: 'c-1',
    currency: 'INR',
    auditTrail: [],
    offlineFlags: [],
    offlineReviewedFlags: [],
    pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
    ...overrides,
  };
}

/** A completed cash payment of 40 on o-1. */
export function opsPayment(overrides: Row = {}): Row {
  return {
    id: 'p-1',
    businessId: 'r-1',
    orderId: 'o-1',
    orderNumber: 'ORD-1',
    paymentNumber: 'PAY-1',
    amount: 40,
    method: 'cash',
    status: 'completed',
    currency: 'INR',
    refunds: [],
    idempotencyKey: null,
    customerInfo: {},
    receipt: {},
    createdAt: new Date('2026-10-20T06:00:00.000Z'),
    ...overrides,
  };
}

/** What the money db doesn't model, seeded per spec. */
export interface OpsExtras {
  devices?: Row[];
  shifts?: Row[];
  allocations?: Row[];
}

const has = (row: Row, where: Row) =>
  Object.entries(where).every(([k, v]) =>
    v && typeof v === 'object' && 'in' in (v as Row)
      ? ((v as { in: unknown[] }).in ?? []).includes(row[k])
      : row[k] === v,
  );

/** The money db with one business, the given orders/payments and extras. */
export function opsDb(
  seed: { orders?: Row[]; payments?: Row[]; refunds?: Row[] } = {},
  extras: OpsExtras = {},
): FakeMoneyDb {
  const db = createFakeMoneyDb({
    orders: seed.orders ?? [opsOrder()],
    payments: seed.payments ?? [],
    refunds: seed.refunds ?? [],
    restaurants: [OPS_BUSINESS],
  });
  db.client.device = {
    findMany: ({ where }: { where: Row }) =>
      Promise.resolve((extras.devices ?? []).filter((d) => has(d, where))),
  };
  db.client.staffShift = {
    findFirst: ({ where }: { where: Row }) =>
      Promise.resolve((extras.shifts ?? []).find((s) => has(s, where)) ?? null),
  };
  db.client.customerReceiptAllocation = {
    count: ({ where }: { where: Row & { receipt?: Row } }) => {
      const { receipt, ...rest } = where;
      return Promise.resolve(
        (extras.allocations ?? []).filter(
          (a) =>
            has(a, rest) &&
            (!receipt || (a.voidedAt ?? null) === receipt.voidedAt),
        ).length,
      );
    },
  };
  return db;
}

/** Drawer behaviour a spec can choose. */
export interface OpsDrawer {
  recorded?: boolean;
  usesDrawers?: boolean;
  /** CQ-3: the business has a session late cash could land in. */
  history?: boolean;
  open?: boolean;
  lateSessionId?: string;
  warning?: unknown;
}

/** The real service over `db`, a drawer stub and a recording emitter. */
export function opsService(
  db: FakeMoneyDb,
  options: { drawer?: OpsDrawer; loyalty?: unknown; invoice?: unknown } = {},
) {
  const d = options.drawer ?? {};
  const drawer = {
    recordTransaction: jest.fn().mockResolvedValue(d.recorded ?? true),
    usesDrawers: jest.fn().mockResolvedValue(d.usesDrawers ?? true),
    hasDrawerHistory: jest.fn().mockResolvedValue(d.history ?? true),
    hasOpenSession: jest.fn().mockResolvedValue(d.open ?? true),
    recordLateCash: jest
      .fn()
      .mockResolvedValue(
        d.lateSessionId
          ? { outcome: 'late', sessionId: d.lateSessionId }
          : { outcome: 'none' },
      ),
    recordOfflineCash: jest.fn().mockResolvedValue(true),
    unrecordedCashWarning: jest.fn().mockResolvedValue(d.warning),
  };
  const events: unknown[] = [];
  const emitter = {
    emit: (name: string, e: unknown) => events.push([name, e]),
  };
  const tax = {
    generateInvoiceNumberInTx:
      options.invoice ?? jest.fn().mockResolvedValue('INV2627/000001'),
  };
  const service = new PaymentService(
    db.client,
    tax as never,
    drawer as never,
    undefined,
    undefined,
    emitter as never,
    undefined,
    options.loyalty as never,
  );
  return { service, drawer, events, tax };
}
