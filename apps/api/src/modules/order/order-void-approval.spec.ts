// QA P1-7: online, voiding a line the kitchen already has, or cancelling an
// order the kitchen has or that has a payment, needs MANAGER+ or a manager's
// single-use approval token for that action on that order, used inside the
// locked write. OrderService on the in-memory money db (as order-kds-followups
// and order-qr-antiabuse), plus a small manager_approvals table so the real
// consumeOrderActionApproval runs against it.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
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
  // The pure helpers the order service reads through the barrel.
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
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
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
  assertBusinessPubliclyUsable: () => undefined,
}));
jest.mock('src/lib/events', () => ({
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
  emitTableUpdated: jest.fn(),
}));

import { Logger } from '@nestjs/common';
import { OrderService } from './order.service';
import {
  NO_DISCOUNT,
  hashApprovalToken,
  voidApprovalColumns,
} from 'src/modules/manager-approval/manager-approval.tokens';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

type Row = Record<string, any>;

const STAFF = { role: 'staff', userId: 'u-staff' };
const MANAGER = { role: 'manager', userId: 'u-mgr2' };
const codeOf = (err: any) => err?.getResponse?.()?.code;
const detailsOf = (err: any) => err?.getResponse?.()?.details;

const line = (id: string, extra: Row = {}) => ({
  id,
  menuItemId: 'm-1',
  name: `Dish ${id}`,
  quantity: 2,
  basePrice: 100,
  totalPrice: 200,
  status: 'pending',
  ...extra,
});

/** i-sent went out on a KOT; i-new was never sent; both pending in status. */
const activeOrder = (overrides: Row = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderSource: 'pos',
  orderType: 'takeaway',
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 400,
  currency: 'INR',
  tableId: null,
  customerId: null,
  items: [
    line('i-sent', { kotPrintedAt: '2026-10-20T09:00:00.000Z' }),
    line('i-new'),
  ],
  pricing: { subtotal: 400, taxAmount: 0, discountAmount: 0, total: 400 },
  discountsApplied: [],
  timestamps: {},
  auditTrail: [],
  ...overrides,
});

function setup(orders: Row[] = [activeOrder()]) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders,
    tables: [],
    restaurants: [
      {
        id: 'r-1',
        currency: 'INR',
        settings: {},
        timezone: 'Asia/Kolkata',
        enabledFeatures: [],
      },
    ],
  });
  db.client.auditLog.create = ({ data }: any) => {
    db.auditLogs.push(data);
    return Promise.resolve(data);
  };
  db.client.outboxEvent = { create: jest.fn() };
  const approvals: Row[] = [];
  db.client.managerApproval = {
    findUnique: jest.fn(({ where }: any) =>
      Promise.resolve(
        approvals.find((a) => a.tokenHash === where.tokenHash) ?? null,
      ),
    ),
    updateMany: jest.fn(({ where, data }: any) => {
      const hit = approvals.filter(
        (a) =>
          a.id === where.id &&
          a.businessId === where.businessId &&
          a.usedAt === null &&
          a.expiresAt > where.expiresAt.gt,
      );
      hit.forEach((a) => Object.assign(a, data));
      return Promise.resolve({ count: hit.length });
    }),
  };
  /** Issue a token as ManagerApprovalService.approve stores it. */
  const grant = (
    token: string,
    action: 'void_after_kot' | 'cancel_order',
    extra: Row = {},
  ) => {
    approvals.push({
      id: `ap-${approvals.length + 1}`,
      businessId: 'r-1',
      approverMemberId: 'bu-mgr',
      approverUserId: 'u-mgr',
      requestedByUserId: 'u-staff',
      action,
      ...NO_DISCOUNT,
      orderId: 'o-1',
      // A void token names its line (the sent chai); a cancel names none.
      itemId: action === 'void_after_kot' ? 'i-sent' : null,
      tokenHash: hashApprovalToken(token),
      expiresAt: new Date(Date.now() + 2 * 60 * 1000),
      usedAt: null,
      usedOnOrderId: null,
      maxAmount: null,
      ...extra,
    });
    return approvals[approvals.length - 1];
  };
  const inventory = {
    reconcile: jest
      .fn()
      .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
    checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
  };
  const menu = {
    items: [
      {
        id: 'm-1',
        name: 'Dish',
        price: 100,
        isAvailable: true,
        categoryId: 'c-1',
      },
    ],
    categories: [],
    modifierGroups: [],
  };
  const service = orderServiceWithPacks(
    db.client,
    {
      emitOrderUpdated: jest.fn(),
      emitOrderCreated: jest.fn(),
      emitItemStatusChanged: jest.fn(),
    } as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    {} as never,
    {} as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    inventory as never,
    {
      getPricingMenu(
        this: { getMenu: (b: string) => unknown },
        b: string,
      ): unknown {
        return this.getMenu(b);
      },
      getMenu: jest.fn().mockResolvedValue(menu),
    } as never,
    { emit: jest.fn() } as never,
    {} as never,
  );
  const order = (id = 'o-1') => db.orders.find((o) => o.id === id)!;
  const item = (id: string) => order().items.find((i: Row) => i.id === id);
  return { db, service, order, item, approvals, grant };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const voidDto = (extra: Row = {}) =>
  ({ reason: 'customer_changed_mind', ...extra }) as never;

describe('QA P1-7: void after the KOT (cancelItem)', () => {
  it('STAFF voiding a line the kitchen has, with no token: 403 MANAGER_APPROVAL_REQUIRED (void_after_kot), nothing changes', async () => {
    const { service, item, order, db } = setup();
    const err = await service
      .cancelItem('r-1', 'o-1', 'u-staff', 'i-sent', voidDto(), STAFF)
      .catch((e) => e);
    expect(err.getStatus()).toBe(403);
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(detailsOf(err)).toEqual({ action: 'void_after_kot' });
    expect(item('i-sent').status).toBe('pending');
    expect(order().pricing.total).toBe(400);
    expect(db.client.managerApproval.findUnique).not.toHaveBeenCalled();
  });

  it('with a valid token: the void goes through, the token is used for this order, the trail names the approver', async () => {
    const { service, item, order, approvals, grant, db } = setup();
    grant('tok-void', 'void_after_kot');
    await service.cancelItem(
      'r-1',
      'o-1',
      'u-staff',
      'i-sent',
      voidDto({ managerApprovalToken: 'tok-void' }),
      STAFF,
    );
    expect(item('i-sent').status).toBe('cancelled');
    expect(order().pricing.total).toBe(200);
    // Looked up by its hash; used once, on this order.
    expect(db.client.managerApproval.findUnique).toHaveBeenCalledWith({
      where: { tokenHash: hashApprovalToken('tok-void') },
    });
    expect(approvals[0].usedAt).toBeInstanceOf(Date);
    expect(approvals[0].usedOnOrderId).toBe('o-1');
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.item_cancelled',
      performedBy: 'u-staff',
      details: expect.objectContaining({
        itemId: 'i-sent',
        approvedBy: 'u-mgr',
        approval: 'manager_pin',
      }),
    });
  });

  it('the token is bound to the signed-in cashier (actor.userId), not the staffId argument', async () => {
    // Issued to u-staff; the route's staffId differs but the actor is u-staff.
    const { service, item, grant } = setup();
    grant('tok-void', 'void_after_kot');
    await service.cancelItem(
      'r-1',
      'o-1',
      'someone-else',
      'i-sent',
      voidDto({ managerApprovalToken: 'tok-void' }),
      STAFF,
    );
    expect(item('i-sent').status).toBe('cancelled');
  });

  it.each([
    ['issued to another cashier', { requestedByUserId: 'u-other' }],
    ['for another order', { orderId: 'o-2' }],
    ['for another line of the same order', { itemId: 'i-new' }],
    ['naming no line', { itemId: null }],
    ['for a cancel, not a void', { action: 'cancel_order', itemId: null }],
    ['already used', { usedAt: new Date() }],
    ['expired', { expiresAt: new Date(Date.now() - 1) }],
    ['from another business', { businessId: 'r-2' }],
  ])(
    'a token %s: 403 MANAGER_APPROVAL_EXPIRED, line intact',
    async (_label, extra) => {
      const { service, item, grant } = setup();
      grant('tok-void', 'void_after_kot', extra);
      const err = await service
        .cancelItem(
          'r-1',
          'o-1',
          'u-staff',
          'i-sent',
          voidDto({ managerApprovalToken: 'tok-void' }),
          STAFF,
        )
        .catch((e) => e);
      expect(err.getStatus()).toBe(403);
      expect(codeOf(err)).toBe('MANAGER_APPROVAL_EXPIRED');
      expect(item('i-sent').status).toBe('pending');
    },
  );

  it('a token voids once: the second void with it is refused', async () => {
    const { service, item, grant } = setup([
      activeOrder({
        items: [
          line('i-sent', { kotPrintedAt: 'x' }),
          line('i-sent2', { kotPrintedAt: 'x' }),
          line('i-new'),
        ],
      }),
    ]);
    grant('tok-void', 'void_after_kot');
    await service.cancelItem(
      'r-1',
      'o-1',
      'u-staff',
      'i-sent',
      voidDto({ managerApprovalToken: 'tok-void' }),
      STAFF,
    );
    const err = await service
      .cancelItem(
        'r-1',
        'o-1',
        'u-staff',
        'i-sent2',
        voidDto({ managerApprovalToken: 'tok-void' }),
        STAFF,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_EXPIRED');
    expect(item('i-sent2').status).toBe('pending');
  });

  it('MANAGER voids a sent line with no token; no approval is looked up or recorded', async () => {
    const { service, item, order, db } = setup();
    await service.cancelItem(
      'r-1',
      'o-1',
      'u-mgr2',
      'i-sent',
      voidDto(),
      MANAGER,
    );
    expect(item('i-sent').status).toBe('cancelled');
    expect(db.client.managerApproval.findUnique).not.toHaveBeenCalled();
    expect(order().auditTrail.at(-1).details).not.toHaveProperty('approvedBy');
  });

  it('a line never sent (no kotPrintedAt, pending, no legacy KOT trail): STAFF voids it, no token', async () => {
    const { service, item, db } = setup();
    await service.cancelItem(
      'r-1',
      'o-1',
      'u-staff',
      'i-new',
      voidDto(),
      STAFF,
    );
    expect(item('i-new').status).toBe('cancelled');
    expect(db.client.managerApproval.findUnique).not.toHaveBeenCalled();
  });

  it('a line the kitchen started (preparing, or prepStartedAt) counts as sent', async () => {
    for (const extra of [
      { status: 'preparing' },
      { prepStartedAt: '2026-10-20T09:05:00.000Z' },
    ]) {
      const { service, item } = setup([
        activeOrder({ items: [line('i-1', extra), line('i-new')] }),
      ]);
      const err = await service
        .cancelItem('r-1', 'o-1', 'u-staff', 'i-1', voidDto(), STAFF)
        .catch((e) => e);
      expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
      expect(item('i-1').status).not.toBe('cancelled');
    }
  });

  it('a legacy KOT in the trail (no per-line lineIds) makes every kitchen line sent', async () => {
    const { service, item } = setup([
      activeOrder({
        items: [line('i-1'), line('i-2')],
        auditTrail: [
          { action: 'order.kot_printed', performedBy: 'u', details: {} },
        ],
      }),
    ]);
    const err = await service
      .cancelItem('r-1', 'o-1', 'u-staff', 'i-1', voidDto(), STAFF)
      .catch((e) => e);
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(item('i-1').status).toBe('pending');
  });

  it('a per-line KOT trail entry (with lineIds) does not by itself mark other lines sent', async () => {
    const { service, item } = setup([
      activeOrder({
        items: [line('i-1', { kotPrintedAt: 'x' }), line('i-2')],
        auditTrail: [
          {
            action: 'order.kot_printed',
            performedBy: 'u',
            details: { lineIds: ['i-1'] },
          },
        ],
      }),
    ]);
    await service.cancelItem('r-1', 'o-1', 'u-staff', 'i-2', voidDto(), STAFF);
    expect(item('i-2').status).toBe('cancelled');
  });

  it('a ready-to-serve line never goes to the kitchen: STAFF voids it', async () => {
    const { service, item } = setup([
      activeOrder({
        items: [
          line('i-drink', { readyToServe: true, kotPrintedAt: 'x' }),
          line('i-new'),
        ],
      }),
    ]);
    await service.cancelItem(
      'r-1',
      'o-1',
      'u-staff',
      'i-drink',
      voidDto(),
      STAFF,
    );
    expect(item('i-drink').status).toBe('cancelled');
  });

  it('ACCOUNTANT and an unknown role count as below MANAGER (fail closed)', async () => {
    for (const actor of [
      { role: 'accountant', userId: 'u-a' },
      { role: 'viewer', userId: 'u-v' },
      { role: null, userId: 'u-n' },
    ]) {
      const { service, item } = setup();
      const err = await service
        .cancelItem('r-1', 'o-1', 'u-x', 'i-sent', voidDto(), actor)
        .catch((e) => e);
      expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
      expect(item('i-sent').status).toBe('pending');
    }
  });

  it('a call with no actor (system path) needs no approval', async () => {
    const { service, item } = setup();
    await service.cancelItem('r-1', 'o-1', 'system', 'i-sent', voidDto());
    expect(item('i-sent').status).toBe('cancelled');
  });
});

describe('QA P1-7: cancelling an order the kitchen has or that has a payment', () => {
  const cancel = { status: 'cancelled', reason: 'Guest left' };

  it('STAFF cancel of an order with a sent line, no token: 403 MANAGER_APPROVAL_REQUIRED (cancel_order)', async () => {
    const { service, order } = setup();
    const err = await service
      .updateOrderStatus('r-1', 'o-1', 'u-staff', cancel as never, STAFF)
      .catch((e) => e);
    expect(err.getStatus()).toBe(403);
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(detailsOf(err)).toEqual({ action: 'cancel_order' });
    expect(order().status).toBe('active');
  });

  it('STAFF cancel of an order with a payment on it (nothing sent): 403 cancel_order', async () => {
    // Paid then refunded: no money held, so only the approval rule stands in the way.
    const { service, order } = setup([
      activeOrder({ items: [line('i-new')], paymentStatus: 'refunded' }),
    ]);
    const err = await service
      .updateOrderStatus('r-1', 'o-1', 'u-staff', cancel as never, STAFF)
      .catch((e) => e);
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(detailsOf(err)).toEqual({ action: 'cancel_order' });
    expect(order().status).toBe('active');
  });

  it('with a cancel_order token: cancelled, token used on the order, trail has approvedBy', async () => {
    const { service, order, approvals, grant } = setup();
    grant('tok-cancel', 'cancel_order');
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-staff',
      { ...cancel, managerApprovalToken: 'tok-cancel' } as never,
      STAFF,
    );
    expect(order().status).toBe('cancelled');
    expect(approvals[0].usedAt).toBeInstanceOf(Date);
    expect(approvals[0].usedOnOrderId).toBe('o-1');
    expect(order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: 'order.status_cancelled',
        performedBy: 'u-staff',
        details: expect.objectContaining({
          approvedBy: 'u-mgr',
          approval: 'manager_pin',
        }),
      }),
    );
  });

  it('a void_after_kot token does not cancel the order', async () => {
    const { service, order, grant } = setup();
    grant('tok-void', 'void_after_kot');
    const err = await service
      .updateOrderStatus(
        'r-1',
        'o-1',
        'u-staff',
        { ...cancel, managerApprovalToken: 'tok-void' } as never,
        STAFF,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_EXPIRED');
    expect(order().status).toBe('active');
  });

  it('STAFF may cancel an order the kitchen never saw and nobody paid, with no token', async () => {
    const { service, order, db } = setup([
      activeOrder({ items: [line('i-new')] }),
    ]);
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-staff',
      cancel as never,
      STAFF,
    );
    expect(order().status).toBe('cancelled');
    expect(db.client.managerApproval.findUnique).not.toHaveBeenCalled();
  });

  it('a sent line that was already voided does not count as the kitchen having the order', async () => {
    const { service, order } = setup([
      activeOrder({
        items: [
          line('i-sent', { kotPrintedAt: 'x', status: 'cancelled' }),
          line('i-new'),
        ],
      }),
    ]);
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-staff',
      cancel as never,
      STAFF,
    );
    expect(order().status).toBe('cancelled');
  });

  it('MANAGER cancels a sent order with no token; no approval recorded', async () => {
    const { service, order } = setup();
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-mgr2',
      cancel as never,
      MANAGER,
    );
    expect(order().status).toBe('cancelled');
    const entry = order().auditTrail.find(
      (e: Row) => e.action === 'order.status_cancelled',
    );
    expect(entry.details).not.toHaveProperty('approvedBy');
  });

  it('other status moves by STAFF (e.g. preparing) need no approval', async () => {
    const { service, order } = setup();
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-staff',
      { status: 'preparing' } as never,
      STAFF,
    );
    expect(order().status).toBe('preparing');
  });

  it('the customer cancelling a waiting order from the tracker is unaffected', async () => {
    const { service, order, db } = setup([
      activeOrder({
        status: 'pending_approval',
        orderSource: 'customer_qr',
        orderType: 'dine_in',
        customerInfo: { name: 'Asha', trackingToken: 'tok' },
        items: [line('i-1', { kotPrintedAt: 'x' })],
      }),
    ]);
    await service.cancelByCustomer('r-1', 'o-1');
    expect(order().status).toBe('cancelled');
    expect(db.client.managerApproval.findUnique).not.toHaveBeenCalled();
  });

  it('STAFF rejecting a waiting QR order (a decision) is unaffected', async () => {
    const { service, order } = setup([
      activeOrder({
        status: 'pending_approval',
        orderSource: 'customer_qr',
        orderType: 'dine_in',
        customerInfo: { name: 'Asha', phone: '+919876543210' },
        items: [line('i-1', { kotPrintedAt: 'x' })],
      }),
    ]);
    await service.rejectQrOrder(
      'r-1',
      'o-1',
      'u-staff',
      'Kitchen closed',
      STAFF,
    );
    expect(order().status).toBe('cancelled');
  });

  it('a cancel with no actor (system path) needs no approval', async () => {
    const { service, order } = setup();
    await service.updateOrderStatus('r-1', 'o-1', 'system', cancel as never);
    expect(order().status).toBe('cancelled');
  });
});

describe('QA P1-7: fewer of a sent line (updateItemQuantity)', () => {
  it('STAFF lowering the quantity of a sent line: 403 void_after_kot, quantity unchanged', async () => {
    const { service, item } = setup();
    const err = await service
      .updateItemQuantity(
        'r-1',
        'o-1',
        'u-staff',
        { itemId: 'i-sent', quantity: 1 } as never,
        STAFF,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(detailsOf(err)).toEqual({ action: 'void_after_kot' });
    expect(item('i-sent').quantity).toBe(2);
  });

  it('CQ-8: a whole-line void token does not lower the quantity (it must name the units)', async () => {
    const { service, item, approvals, grant } = setup();
    grant('tok-void', 'void_after_kot');
    const err: any = await service
      .updateItemQuantity(
        'r-1',
        'o-1',
        'u-staff',
        {
          itemId: 'i-sent',
          quantity: 1,
          managerApprovalToken: 'tok-void',
        } as never,
        STAFF,
      )
      .catch((e) => e);
    expect(err.getResponse().code).toBe('MANAGER_APPROVAL_EXPIRED');
    expect(item('i-sent').quantity).toBe(2);
    expect(approvals[0].usedAt).toBeNull();
  });

  it('with a void_after_kot token for the units taken off (2 → 1: one) it goes through, audited with approvedBy', async () => {
    const { service, item, order, approvals, grant } = setup();
    grant('tok-void', 'void_after_kot', voidApprovalColumns(1));
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-staff',
      {
        itemId: 'i-sent',
        quantity: 1,
        managerApprovalToken: 'tok-void',
      } as never,
      STAFF,
    );
    expect(item('i-sent').quantity).toBe(1);
    expect(approvals[0].usedOnOrderId).toBe('o-1');
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.item_quantity_updated',
      details: expect.objectContaining({
        approvedBy: 'u-mgr',
        approval: 'manager_pin',
      }),
    });
  });

  it('STAFF raising the quantity of a sent line needs nothing', async () => {
    const { service, item, db } = setup();
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-staff',
      { itemId: 'i-sent', quantity: 3 } as never,
      STAFF,
    );
    expect(item('i-sent').quantity).toBe(3);
    expect(db.client.managerApproval.findUnique).not.toHaveBeenCalled();
  });

  it('STAFF lowering an unsent line needs nothing', async () => {
    const { service, item } = setup();
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-staff',
      { itemId: 'i-new', quantity: 1 } as never,
      STAFF,
    );
    expect(item('i-new').quantity).toBe(1);
  });

  it('MANAGER lowers a sent line with no token', async () => {
    const { service, item } = setup();
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-mgr2',
      { itemId: 'i-sent', quantity: 1 } as never,
      MANAGER,
    );
    expect(item('i-sent').quantity).toBe(1);
  });
});

describe('QA P1-7: removing a sent line (removeItemFromOrder)', () => {
  it('STAFF removing a sent line: 403 void_after_kot (this route carries no token), line kept', async () => {
    const { service, order } = setup();
    const err = await service
      .removeItemFromOrder('r-1', 'o-1', 'u-staff', 'i-sent', STAFF)
      .catch((e) => e);
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(detailsOf(err)).toEqual({ action: 'void_after_kot' });
    expect(order().items.map((i: Row) => i.id)).toEqual(['i-sent', 'i-new']);
  });

  it('STAFF removing an unsent line is fine', async () => {
    const { service, order } = setup();
    await service.removeItemFromOrder('r-1', 'o-1', 'u-staff', 'i-new', STAFF);
    expect(order().items.map((i: Row) => i.id)).toEqual(['i-sent']);
  });

  it('MANAGER removes a sent line', async () => {
    const { service, order } = setup();
    await service.removeItemFromOrder(
      'r-1',
      'o-1',
      'u-mgr2',
      'i-sent',
      MANAGER,
    );
    expect(order().items.map((i: Row) => i.id)).toEqual(['i-new']);
  });
});

describe('QA P1-7: a command captured online and sent through sync follows the online rule', () => {
  // SyncService builds an OfflineContext with `online: true` for a command
  // "captured while online" (grantId 'online'); its doc says "online rules
  // apply". Sync refuses approval tokens, so below MANAGER the online rule
  // can only mean a refusal.
  const onlineCtx = () => ({
    commandId: 'cmd-1',
    kind: 'order.voidItem',
    deviceId: 'd-1',
    seq: 1,
    hash: 'h',
    prevHash: 'p',
    capturedAt: new Date(),
    grantId: 'online',
    online: true,
    actor: { userId: 'u-staff', name: 'Sam', role: 'staff' },
    menuRevision: 1,
    fields: {},
    notes: {},
    flags: new Set<string>(),
    noop: false,
    commit: jest.fn().mockResolvedValue(undefined),
  });

  it('STAFF void of a sent line via an online-captured sync command is refused', async () => {
    const { service, item } = setup();
    const err = await service
      .cancelItem(
        'r-1',
        'o-1',
        'u-staff',
        'i-sent',
        voidDto(),
        STAFF,
        onlineCtx() as never,
      )
      .catch((e) => e);
    expect(err?.getStatus?.()).toBe(403);
    expect(item('i-sent').status).toBe('pending');
  });

  it('STAFF cancel of a sent order via an online-captured sync command is refused', async () => {
    const { service, order } = setup();
    const err = await service
      .updateOrderStatus(
        'r-1',
        'o-1',
        'u-staff',
        { status: 'cancelled', reason: 'x' } as never,
        STAFF,
        { offline: { ...onlineCtx(), kind: 'order.status' } as never },
      )
      .catch((e) => e);
    expect(err?.getStatus?.()).toBe(403);
    expect(order().status).toBe('active');
  });
});
