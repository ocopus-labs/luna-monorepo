// CH-FX1: the latent order-status bugs CH-5b reported (and preserved).
//  1. The offline cancel rule skips voided lines, as the online one does.
//     Not reachable before either: `lineSentToKitchen` is already false for
//     a cancelled line (`isKitchenLine`). Both now call one helper
//     (`liveLineSentToKitchen`); these tests pin the parity.
//  2. REFUND_REQUIRED names the money held rounded, with its currency.
// OrderService on the in-memory money db, as order-status-characterization.
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { Logger } from '@nestjs/common';
import { createFakeMoneyDb } from '../../../test/helpers/fake-money-db';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

type Row = Record<string, any>;

const STAFF = { role: 'staff', userId: 'u-1' };
const MANAGER = { role: 'manager', userId: 'm-1' };
const codeOf = (err: any) => err?.getResponse?.()?.code;
const messageOf = (err: any) => err?.getResponse?.()?.message;

const line = (overrides: Row) => ({
  menuItemId: 'm-1',
  name: 'Thali',
  quantity: 1,
  basePrice: 150,
  totalPrice: 150,
  ...overrides,
});

/** The kitchen had line 1, then it was voided; line 2 hasn't gone yet. */
const voidedKitchenLineOrder = () => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderSource: 'pos',
  orderType: 'dine_in',
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 150,
  currency: 'INR',
  tableId: null,
  customerId: null,
  invoiceNumber: null,
  riskFlags: [],
  customerInfo: null,
  items: [
    line({
      id: 'i-1',
      status: 'cancelled',
      kotPrintedAt: '2026-10-20T10:01:00.000Z',
    }),
    line({ id: 'i-2', status: 'pending' }),
  ],
  pricing: { subtotal: 150, taxAmount: 0, discountAmount: 0, total: 150 },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-20T10:00:00.000Z' },
  createdAt: new Date('2026-10-20T10:00:00.000Z'),
  updatedAt: new Date('2026-10-20T10:00:00.000Z'),
  auditTrail: [],
  deletedAt: null,
});

function setup(seed: { orders: Row[]; payments?: Row[] }) {
  const db = createFakeMoneyDb({
    orders: seed.orders,
    payments: seed.payments ?? [],
    tables: [],
    restaurants: [
      { id: 'r-1', currency: 'INR', settings: {}, enabledFeatures: ['kds'] },
    ],
  });
  db.client.business.findUnique = jest.fn(() =>
    Promise.resolve({ settings: {}, enabledFeatures: ['kds'] }),
  );
  const service = orderServiceWithPacks(
    db.client,
    { emitOrderUpdated: jest.fn(), emitOrderCreated: jest.fn() } as never,
    { checkOrderLimit: jest.fn() } as never,
    {} as never,
    {} as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    {
      reconcile: jest
        .fn()
        .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
      checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
    } as never,
    {
      getPricingMenu(
        this: { getMenu: (b: string) => unknown },
        b: string,
      ): unknown {
        return this.getMenu(b);
      },
      getMenu: jest.fn().mockResolvedValue({ items: [] }),
    } as never,
    { emit: jest.fn() } as never,
    {} as never,
  );
  const order = () => db.orders.find((o) => o.id === 'o-1');
  return { service, order };
}

/** An offline cancel replayed from a STAFF device, no manager approval. */
const offlineStaffCancel = () => ({
  commandId: 'cmd-1',
  online: false,
  actor: { userId: 'u-1', name: 'Asha', role: 'staff' },
  fields: {},
  flags: new Set(),
  notes: {} as Record<string, unknown>,
  noop: false,
  commit: jest.fn().mockResolvedValue(undefined),
});

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('CH-FX1: a voided kitchen line does not make a cancel a manager’s call', () => {
  it('offline: a STAFF cancel with no approver stands', async () => {
    const { service, order } = setup({ orders: [voidedKitchenLineOrder()] });
    const offline = offlineStaffCancel();
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled', reason: 'Guest left' },
      STAFF,
      { offline: offline as never },
    );
    expect(order().status).toBe('cancelled');
    expect(offline.notes.cancelApprovalRefused).toBeUndefined();
    expect(offline.commit).toHaveBeenCalledTimes(1);
  });

  it('online: the same STAFF cancel needs no manager either (the rule both share)', async () => {
    const { service, order } = setup({ orders: [voidedKitchenLineOrder()] });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled', reason: 'Guest left' },
      STAFF,
    );
    expect(order().status).toBe('cancelled');
  });

  it('offline: a live line the kitchen has still needs a manager', async () => {
    const sent = voidedKitchenLineOrder();
    sent.items[1] = line({
      id: 'i-2',
      status: 'pending',
      kotPrintedAt: '2026-10-20T10:02:00.000Z',
    });
    const { service, order } = setup({ orders: [sent] });
    const err = await service
      .updateOrderStatus('r-1', 'o-1', 'u-1', { status: 'cancelled' }, STAFF, {
        offline: offlineStaffCancel() as never,
      })
      .catch((e) => e);
    expect(codeOf(err)).toBe('OFFLINE_ACTION_NOT_ALLOWED');
    expect(order().status).toBe('active');
  });
});

describe('CH-FX1: REFUND_REQUIRED names the money held, rounded, in its currency', () => {
  it('two payments summing to float dust read INR 0.30, not 0.30000000000000004', async () => {
    const paid = {
      ...voidedKitchenLineOrder(),
      paymentStatus: 'partial',
      balanceDue: 149.7,
    };
    const { service, order } = setup({
      orders: [paid],
      payments: [0.1, 0.2].map((amount, i) => ({
        id: `p-${i}`,
        businessId: 'r-1',
        orderId: 'o-1',
        amount,
        method: 'cash',
        status: 'completed',
      })),
    });
    const err = await service
      .updateOrderStatus(
        'r-1',
        'o-1',
        'm-1',
        { status: 'cancelled' } as never,
        MANAGER,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('REFUND_REQUIRED');
    expect(messageOf(err)).toBe(
      'This order has INR 0.30 paid on it. Refund the payment(s) before cancelling it.',
    );
    expect(order().status).toBe('active');
  });
});
