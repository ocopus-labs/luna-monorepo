/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- jest mocks and fake-db rows are untyped */
// CQ-8: cancel part of a line after the KOT (1 of 4 naan): the line split
// into a kept part (same id) and a cancelled part, the bill re-priced, the
// approval bound to the line and the quantity, a repeat answered unchanged.
// Fixtures: order-items-fixtures (OrderService on the in-memory money db).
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
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
  assertBusinessPubliclyUsable: () => undefined,
}));
jest.mock('src/lib/events', () => ({
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: jest.requireActual('src/lib/events/order.events')
    .OrderStatusChangedEvent,
  emitTableUpdated: jest.fn(),
}));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { priceOrder } from '@ocopus/domain';
import {
  NO_DISCOUNT,
  hashApprovalToken,
  voidApprovalColumns,
} from 'src/modules/manager-approval/manager-approval.tokens';
import {
  MANAGER,
  STAFF,
  activeOrder,
  codeOf,
  lastTrail,
  line,
  quietLogs,
  rejectionOf,
  setup,
  snapshot,
  voidCtx,
  voidDto,
  type Actor,
  type Harness,
  type Row,
} from '../../../test/helpers/order-items-fixtures';

quietLogs();

const PART = '0192f3a1-7c00-7abc-8def-3000000000a1';
const KOT_AT = '2026-11-14T12:00:00.000Z';
const GST = {
  mode: 'regime' as const,
  regime: 'gst_india' as const,
  regionCode: '29',
  placeOfSupply: '29',
};
const GRANT = { grantStaff: { caps: { voidAfterKot: true } } };

/** 4 butter naan at ₹45 (5 % GST) the kitchen has started. */
const naan = (extra: Row = {}) =>
  line('i-naan', {
    name: 'Butter Naan',
    quantity: 4,
    basePrice: 45,
    totalPrice: 180,
    taxRate: 5,
    status: 'preparing',
    kotPrintedAt: KOT_AT,
    kotRound: 1,
    prepStartedAt: KOT_AT,
    ...extra,
  });
const dal = () =>
  line('i-dal', {
    name: 'Dal',
    quantity: 1,
    basePrice: 220,
    totalPrice: 220,
    taxRate: 5,
    status: 'preparing',
    kotPrintedAt: KOT_AT,
    kotRound: 1,
  });

/** The engine's own price of `lines`: 10 % off, 10 % service charge, intra-state GST. */
const engine = (lines: Row[]) =>
  priceOrder({
    lines: lines.map((l) => ({
      id: l.id,
      name: l.name,
      amount: l.totalPrice,
      taxRate: l.taxRate,
      ...(l.lineDiscount && { lineDiscount: l.lineDiscount }),
    })),
    serviceChargeRate: 10,
    discount: { type: 'percentage', value: 10 },
    tax: GST,
  } as never);

/** A dine-in bill of `items`, priced by the engine as the order route would. */
const billOf = (items: Row[]) => {
  const pricing = engine(items);
  return activeOrder({
    orderType: 'dine_in',
    status: 'preparing',
    items,
    discountsApplied: [{ type: 'percentage', value: 10 }],
    pricing: { ...pricing, taxContext: GST, serviceChargeRate: 10 },
    balanceDue: pricing.total,
  });
};

const cancelPart = (t: Harness, dto: Row, actor: Actor = MANAGER, ctx?: Row) =>
  t.service.cancelItem(
    'r-1',
    'o-1',
    actor.userId,
    'i-naan',
    voidDto(dto),
    actor,
    ctx as never,
  );

const shape = (t: Harness) =>
  t.order().items.map((i: Row) => [i.id, i.quantity, i.totalPrice, i.status]);

describe('CQ-8 cancelItem with a quantity (1 of 4 naan after the KOT)', () => {
  it('splits the line: 3 kept on the same id, 1 cancelled on a new line, KOT stamp and round on both', async () => {
    const t = setup([billOf([naan(), dal()])]);
    await cancelPart(t, { quantity: 1, cancelledLineId: PART });
    expect(shape(t)).toEqual([
      ['i-naan', 3, 135, 'preparing'],
      [PART, 1, 45, 'cancelled'],
      ['i-dal', 1, 220, 'preparing'],
    ]);
    const [kept, part] = t.order().items;
    for (const i of [kept, part]) {
      expect(i).toMatchObject({
        kotPrintedAt: KOT_AT,
        kotRound: 1,
        name: 'Butter Naan',
      });
    }
    expect(part).toMatchObject({
      splitFrom: 'i-naan',
      cancellationReason: 'customer_changed_mind',
      cancelledBy: 'u-mgr',
      // The kitchen had started it: its stock is waste.
      cancelledAfterPrep: true,
    });
    expect(kept).not.toHaveProperty('cancellationReason');
    expect(kept).not.toHaveProperty('splitFrom');
  });

  it('re-prices like a fresh bill of 3 naan + dal: discount, service charge, GST heads', async () => {
    const t = setup([billOf([naan(), dal()])]);
    const before = t.order().pricing.total;
    await cancelPart(t, { quantity: 1, cancelledLineId: PART });
    const want = engine([naan({ quantity: 3, totalPrice: 135 }), dal()]);
    const got = t.order().pricing;
    expect(got.subtotal).toBe(355);
    for (const k of [
      'subtotal',
      'discountAmount',
      'serviceCharge',
      'taxAmount',
      'total',
    ]) {
      expect(got[k]).toBe((want as Row)[k]);
    }
    expect(got.taxBreakdown).toEqual(want.taxBreakdown);
    expect(got.total).toBeLessThan(before);
    expect(t.order().balanceDue).toBe(want.total);
  });

  it('a fixed line discount scales with each part (₹40 off 4: ₹30 kept, ₹10 cancelled)', async () => {
    const t = setup([
      billOf([
        naan({ lineDiscount: { type: 'fixed', value: 40, amount: 40 } }),
        dal(),
      ]),
    ]);
    await cancelPart(t, { quantity: 1, cancelledLineId: PART });
    const [kept, part] = t.order().items;
    expect(kept.lineDiscount).toMatchObject({ type: 'fixed', value: 30 });
    expect(part.lineDiscount).toMatchObject({ type: 'fixed', value: 10 });
    expect(t.order().pricing.lineDiscountAmount).toBe(30);
  });

  it('records the quantity on the trail and tells the kitchen the new line is cancelled', async () => {
    const t = setup([billOf([naan(), dal()])]);
    const res = await cancelPart(t, {
      quantity: 1,
      cancelledLineId: PART,
      note: 'table asked',
    });
    expect(lastTrail(t)).toMatchObject({
      action: 'order.item_cancelled',
      performedBy: 'u-mgr',
      details: {
        itemId: 'i-naan',
        itemName: 'Butter Naan',
        quantity: 1,
        cancelledItemId: PART,
        keptQuantity: 3,
        reason: 'customer_changed_mind',
        note: 'table asked',
      },
    });
    expect(t.gateway.emitItemStatusChanged).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ itemId: PART, status: 'cancelled' }),
    );
    expect(res.message).toBe('Item cancelled');
    // Stock reconciles the split lines in the same transaction.
    expect(t.inventory.reconcile).toHaveBeenCalled();
  });

  it('online without a cancelledLineId: the server mints the part id', async () => {
    const t = setup([billOf([naan(), dal()])]);
    await cancelPart(t, { quantity: 2 });
    const [kept, part] = t.order().items;
    expect(part.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(part).toMatchObject({
      quantity: 2,
      splitFrom: 'i-naan',
      status: 'cancelled',
    });
    expect(kept.quantity).toBe(2);
  });

  it('the whole quantity is a whole-line void (no split)', async () => {
    const t = setup([billOf([naan(), dal()])]);
    await cancelPart(t, { quantity: 4, cancelledLineId: PART });
    expect(t.order().items.map((i: Row) => [i.id, i.status])).toEqual([
      ['i-naan', 'cancelled'],
      ['i-dal', 'preparing'],
    ]);
    expect(lastTrail(t).details).toMatchObject({
      itemId: 'i-naan',
      quantity: 4,
    });
    expect(lastTrail(t).details).not.toHaveProperty('cancelledItemId');
  });

  it.each([5, 0, 1.5])(
    'quantity %p: 400, nothing changed',
    async (quantity) => {
      const t = setup([billOf([naan(), dal()])]);
      const before = snapshot(t.order());
      const err = await rejectionOf(
        cancelPart(t, { quantity, cancelledLineId: PART }),
      );
      expect(err).toBeInstanceOf(BadRequestException);
      expect(snapshot(t.order())).toEqual(before);
    },
  );
});

describe('CQ-8 idempotency: the same partial cancel sent twice', () => {
  it('cancels once; the repeat answers the order as it is, with no second event', async () => {
    const t = setup([billOf([naan(), dal()])]);
    await cancelPart(t, { quantity: 1, cancelledLineId: PART });
    const after = snapshot(t.order());
    t.gateway.emitItemStatusChanged.mockClear();
    const res = await cancelPart(t, {
      quantity: 1,
      cancelledLineId: PART.toUpperCase(),
    });
    expect(snapshot(t.order())).toEqual(after);
    expect((res.order as Row).id).toBe('o-1');
    expect(t.gateway.emitItemStatusChanged).not.toHaveBeenCalled();
  });

  it('replayed from a device: noop', async () => {
    const t = setup([billOf([naan(), dal()])]);
    const dto = { quantity: 1, cancelledLineId: PART };
    await cancelPart(t, dto, STAFF, voidCtx(GRANT));
    const after = snapshot(t.order());
    const ctx = voidCtx(GRANT);
    await cancelPart(t, dto, STAFF, ctx);
    expect(ctx.noop).toBe(true);
    expect(snapshot(t.order())).toEqual(after);
  });

  it('an id another line already has: 409', async () => {
    const t = setup([billOf([naan(), dal()])]);
    const err = await rejectionOf(
      cancelPart(t, { quantity: 1, cancelledLineId: 'i-dal' }),
    );
    expect(err).toBeInstanceOf(ConflictException);
  });
});

describe('CQ-8 offline parity', () => {
  it('a device partial void must name its part (400 without it)', async () => {
    const t = setup([billOf([naan(), dal()])]);
    const ctx = voidCtx(GRANT);
    const err = await rejectionOf(cancelPart(t, { quantity: 1 }, STAFF, ctx));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(ctx.commit).not.toHaveBeenCalled();
  });

  it('a device partial void under the grant: the same two lines the reducer makes', async () => {
    const t = setup([billOf([naan(), dal()])]);
    await cancelPart(
      t,
      { quantity: 1, cancelledLineId: PART },
      STAFF,
      voidCtx(GRANT),
    );
    expect(shape(t)).toEqual([
      ['i-naan', 3, 135, 'preparing'],
      [PART, 1, 45, 'cancelled'],
      ['i-dal', 1, 220, 'preparing'],
    ]);
  });

  it('a device partial void after the KOT with no grant or approver: refused', async () => {
    const t = setup([billOf([naan(), dal()])]);
    const err = await rejectionOf(
      cancelPart(t, { quantity: 1, cancelledLineId: PART }, STAFF, voidCtx()),
    );
    expect(codeOf(err)).toBe('OFFLINE_ACTION_NOT_ALLOWED');
  });
});

describe('CQ-8 manager approval bound to the line and the quantity', () => {
  /** A STAFF till with a token row as ManagerApprovalService.approve stores it. */
  function withApproval(columns: Row, itemId = 'i-naan') {
    const t = setup([billOf([naan(), dal()])]);
    const row: Row = {
      id: 'ap-1',
      businessId: 'r-1',
      approverMemberId: 'bu-mgr',
      approverUserId: 'u-mgr',
      requestedByUserId: 'u-staff',
      action: 'void_after_kot',
      ...columns,
      orderId: 'o-1',
      itemId,
      tokenHash: hashApprovalToken('tok-1'),
      expiresAt: new Date(Date.now() + 120_000),
      usedAt: null,
    };
    t.db.client.managerApproval = {
      findUnique: jest.fn(({ where }: Row) =>
        Promise.resolve(row.tokenHash === where.tokenHash ? row : null),
      ),
      updateMany: jest.fn(({ data }: Row) => {
        if (row.usedAt !== null) return Promise.resolve({ count: 0 });
        Object.assign(row, data);
        return Promise.resolve({ count: 1 });
      }),
    };
    return { t, row };
  }
  const staffCancel = (t: Harness, quantity?: number) =>
    cancelPart(
      t,
      {
        ...(quantity !== undefined && { quantity }),
        cancelledLineId: PART,
        managerApprovalToken: 'tok-1',
      },
      STAFF,
    );

  it('without a token: 403 MANAGER_APPROVAL_REQUIRED', async () => {
    const t = setup([billOf([naan(), dal()])]);
    const err = await rejectionOf(
      cancelPart(t, { quantity: 1, cancelledLineId: PART }, STAFF),
    );
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
  });

  it('a token for 1 of this line cancels 1, recorded with the approver', async () => {
    const { t, row } = withApproval(voidApprovalColumns(1));
    await staffCancel(t, 1);
    expect(t.order().items[0].quantity).toBe(3);
    expect(row.usedAt).toEqual(expect.any(Date));
    expect(lastTrail(t).details).toMatchObject({
      quantity: 1,
      approvedBy: 'u-mgr',
      approval: 'manager_pin',
    });
  });

  it.each<[string, Row, number | undefined, string]>([
    ['a whole-line token used for 1 of 4', NO_DISCOUNT, 1, 'i-naan'],
    ['a token for 1 used for 2', voidApprovalColumns(1), 2, 'i-naan'],
    [
      'a token for 1 used for the whole line',
      voidApprovalColumns(1),
      undefined,
      'i-naan',
    ],
    ['a token for 1 of another line', voidApprovalColumns(1), 1, 'i-dal'],
  ])(
    '%s: 403 MANAGER_APPROVAL_EXPIRED, nothing changed, token unused',
    async (_label, columns, quantity, itemId) => {
      const { t, row } = withApproval(columns, itemId);
      const before = snapshot(t.order());
      const err = await rejectionOf(staffCancel(t, quantity));
      expect(codeOf(err)).toBe('MANAGER_APPROVAL_EXPIRED');
      expect(snapshot(t.order())).toEqual(before);
      expect(row.usedAt).toBeNull();
    },
  );

  it('lowering the quantity (4 → 3) binds the approval to the units taken off', async () => {
    const t = setup([
      activeOrder({
        items: [naan({ status: 'pending', prepStartedAt: undefined }), dal()],
      }),
    ]);
    const require = jest.spyOn(t.service as any, 'requireOrderActionApproval');
    await t.service.updateItemQuantity(
      'r-1',
      'o-1',
      MANAGER.userId,
      { itemId: 'i-naan', quantity: 3 },
      MANAGER,
    );
    expect(require).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'void',
        itemId: 'i-naan',
        quantity: 1,
      }),
    );
  });
});
