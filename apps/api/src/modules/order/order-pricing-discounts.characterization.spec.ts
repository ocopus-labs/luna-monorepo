/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- the in-memory money db and jest mock args are untyped */
// CH-9 characterisation: the discount rules (quote + applyDiscount) and applyDiscount. The branches of OrderService's
// pricing and discount code that no other spec reached (found by
// recording which branches the whole API suite executes), pinned before
// the split into order/pricing/; they pass unchanged after it. Fixtures:
// test/helpers/order-pricing-harness.ts.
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
  generateOrderNumber: () => 'ORD-NEW',
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { OrderService } from './order.service';
import {
  FLAT,
  STAFF,
  MANAGER,
  item,
  order,
  approvalRow,
  setup,
  offlineCtx,
  quoteLine,
  lastAudit,
  type Row,
  muteLoggers,
} from '../../../test/helpers/order-pricing-harness';

muteLoggers();

// ---------------------------------------------------------------------------
// 4. discount rules (quote + applyDiscount)
// ---------------------------------------------------------------------------

describe('discount rules', () => {
  const quote = (
    s: OrderService,
    discount: Row,
    actor: Row = MANAGER,
    extra: Row = {},
  ) =>
    s.quoteOrder(
      'r-1',
      {
        orderType: 'takeaway',
        items: [quoteLine()],
        discount,
        ...extra,
      } as never,
      actor,
    );

  it.each([
    ['negative', -5],
    ['NaN', 'abc'],
  ])('a %s value is a 400', async (_l, value) => {
    const { service } = setup();
    const p = quote(service, { type: 'fixed', value });
    await expect(p).rejects.toBeInstanceOf(BadRequestException);
    await expect(p).rejects.toThrow('Discount must be zero or more');
  });

  it('a percentage over 100 is a 400', async () => {
    const { service } = setup();
    const p = quote(service, { type: 'percentage', value: 101 });
    await expect(p).rejects.toBeInstanceOf(BadRequestException);
    await expect(p).rejects.toThrow('A percentage discount cannot exceed 100%');
  });

  it('a fixed discount over the subtotal is a 400 naming both', async () => {
    const { service, find } = setup();
    await expect(quote(service, { type: 'fixed', value: 500 })).rejects.toThrow(
      'A fixed discount (500) cannot exceed the subtotal (100)',
    );
    // Within 0.001 of the subtotal is allowed.
    const ok = await quote(service, { type: 'fixed', value: 100.001 });
    expect(ok.pricing.discountAmount).toBe(100);
    // applyDiscount refuses the same way, writing nothing.
    const p = service.applyDiscount(
      'r-1',
      'o-1',
      'u-mgr',
      { type: 'fixed', value: 100.5 } as never,
      MANAGER,
    );
    await expect(p).rejects.toBeInstanceOf(BadRequestException);
    expect(find().discountsApplied).toEqual([]);
  });

  it('a fixed discount on a subtotal of 0 counts as 0 % (a STAFF member may take it)', async () => {
    const { service, find } = setup({
      orders: [
        order({
          items: [item('i-1', 0)],
          pricing: {
            subtotal: 0,
            discountAmount: 0,
            total: 0,
            taxContext: FLAT,
          },
          balanceDue: 0,
        }),
      ],
    });
    const res = await service.applyDiscount(
      'r-1',
      'o-1',
      'u-staff',
      { type: 'fixed', value: 0.001, reason: 'r' } as never,
      STAFF,
    );
    expect(res.message).toBe('Discount applied');
    expect(find().pricing).toMatchObject({
      subtotal: 0,
      discountType: 'fixed',
      discountValue: 0.001,
      discountAmount: 0,
      total: 0,
    });
  });

  it('STAFF over 20 % without a token: 403 DISCOUNT_REQUIRES_MANAGER (quote and apply)', async () => {
    const { service, find } = setup();
    const q = quote(service, { type: 'percentage', value: 21 }, STAFF);
    await expect(q).rejects.toBeInstanceOf(ForbiddenException);
    await expect(q).rejects.toMatchObject({
      response: {
        code: 'DISCOUNT_REQUIRES_MANAGER',
        message: 'Discounts above 20% need a manager.',
      },
    });
    // Exactly 20 % (and a fixed ₹20 of ₹100) is within the cap.
    const at = await quote(service, { type: 'fixed', value: 20 }, STAFF);
    expect(at.pricing.total).toBe(80);
    const a = service.applyDiscount(
      'r-1',
      'o-1',
      'u-staff',
      { type: 'fixed', value: 20.5 } as never,
      STAFF,
    );
    await expect(a).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
    expect(find().discountsApplied).toEqual([]);
  });

  it('no actor counts as below MANAGER', async () => {
    const { service } = setup();
    await expect(
      service.quoteOrder('r-1', {
        orderType: 'takeaway',
        items: [quoteLine()],
        discount: { type: 'percentage', value: 25 },
      } as never),
    ).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
  });

  it('STAFF over the cap with a token: the quote checks the approval without using it', async () => {
    const { service, db, approvals } = setup({ approval: approvalRow() });
    const res = await quote(service, { type: 'percentage', value: 30 }, STAFF, {
      managerApprovalToken: 'tok-1',
    });
    expect(res.pricing).toMatchObject({ discountAmount: 30, total: 70 });
    expect(db.client.managerApproval.findUnique).toHaveBeenCalledTimes(1);
    expect(db.client.managerApproval.updateMany).not.toHaveBeenCalled();
    expect(approvals[0].usedAt).toBeNull();
  });

  it('STAFF over the cap with a token for another discount: 403 MANAGER_APPROVAL_EXPIRED', async () => {
    const { service } = setup({ approval: approvalRow({ discountValue: 25 }) });
    await expect(
      quote(service, { type: 'percentage', value: 30 }, STAFF, {
        managerApprovalToken: 'tok-1',
      }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
  });

  it('STAFF over the cap with a token: applyDiscount uses it once, credited to the approver', async () => {
    const { service, find, approvals } = setup({ approval: approvalRow() });
    await service.applyDiscount(
      'r-1',
      'o-1',
      'u-staff',
      {
        type: 'percentage',
        value: 30,
        reason: 'regular',
        managerApprovalToken: 'tok-1',
      } as never,
      STAFF,
    );
    expect(approvals[0]).toMatchObject({ usedOnOrderId: 'o-1' });
    expect(approvals[0].usedAt).toBeInstanceOf(Date);
    const o = find();
    expect(o.discountsApplied).toEqual([
      {
        id: expect.any(String),
        type: 'percentage',
        value: 30,
        amount: 30,
        reason: 'regular',
        approvedBy: 'u-mgr',
      },
    ]);
    expect(lastAudit(o)).toEqual({
      action: 'order.discount_applied',
      performedBy: 'u-staff',
      performedAt: expect.any(String),
      details: {
        type: 'percentage',
        value: 30,
        amount: 30,
        approvedBy: 'u-mgr',
      },
    });
    expect(o.pricing).toMatchObject({ discountAmount: 30, total: 70 });
    // The same token again is used up.
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-staff',
        {
          type: 'percentage',
          value: 30,
          managerApprovalToken: 'tok-1',
        } as never,
        STAFF,
      ),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
  });

  it('a MANAGER over the cap needs no approval', async () => {
    const { service, db } = setup();
    const res = await quote(service, { type: 'percentage', value: 60 });
    expect(res.pricing).toMatchObject({ discountAmount: 60, total: 40 });
    expect(db.client.managerApproval.findUnique).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 10. applyDiscount
// ---------------------------------------------------------------------------

describe('applyDiscount', () => {
  it('a line discount on a ₹0 line and a zero order discount: judged as the order discount alone', async () => {
    const s = setup({
      orders: [
        order({
          items: [
            item('i-1', 100),
            item('i-2', 0, {
              lineDiscount: { type: 'fixed', value: 5, amount: 0 },
            }),
          ],
        }),
      ],
    });
    await s.service.applyDiscount(
      'r-1',
      'o-1',
      'u-staff',
      { type: 'fixed', value: 0, reason: 'none' } as never,
      STAFF,
    );
    const o = s.find();
    expect(o.pricing).toMatchObject({
      subtotal: 100,
      discountAmount: 0,
      total: 100,
    });
    // CH-FX2: no discount in force, so no discount line on the receipt.
    expect(o.discountsApplied).toEqual([]);
  });

  it('CH-FX2: a zero discount over an existing one clears it', async () => {
    const s = setup({
      orders: [
        order({
          pricing: {
            ...order().pricing,
            discountType: 'percentage',
            discountValue: 10,
            discountAmount: 10,
            total: 90,
          },
          balanceDue: 90,
        }),
      ],
    });
    await s.service.applyDiscount(
      'r-1',
      'o-1',
      'u-mgr',
      { type: 'percentage', value: 0, reason: 'remove' } as never,
      MANAGER,
    );
    const o = s.find();
    // CH-FX2 (was: value 0 is falsy, so the stored ₹10 was re-applied as a
    // fixed discount rather than removed).
    expect(o.pricing).toMatchObject({ discountAmount: 0, total: 100 });
    expect(o.pricing.discountType).toBeUndefined();
    expect(o.pricing.discountValue).toBeUndefined();
    expect(o.balanceDue).toBe(100);
    expect(o.discountsApplied).toEqual([]);
  });

  it('CH-FX2: a second discount replaces the first discount line (one line, the current amount)', async () => {
    const s = setup();
    const discount = (value: number, reason: string) =>
      s.service.applyDiscount(
        'r-1',
        'o-1',
        'u-mgr',
        { type: 'fixed', value, reason } as never,
        MANAGER,
      );
    await discount(10, 'regular');
    await discount(15, 'birthday');
    const o = s.find();
    expect(o.pricing).toMatchObject({ discountAmount: 15, total: 85 });
    expect(o.discountsApplied).toEqual([
      {
        id: expect.any(String),
        type: 'fixed',
        value: 15,
        amount: 15,
        reason: 'birthday',
      },
    ]);
    // Both are on the order's trail.
    const applied = o.auditTrail.filter(
      (e: Row) => e.action === 'order.discount_applied',
    );
    expect(applied.map((e: Row) => e.details.amount)).toEqual([10, 15]);
  });

  it('CH-FX2: a new discount over an offline write-off replaces both lines, as the pricing replaces both (pinned; follow-up)', async () => {
    // OFF-06 folds a write-off into the fixed discount value (₹10 + ₹5);
    // a manager's new discount replaces that value, so the write-off leaves
    // the pricing (as before this PR) and now its line leaves too.
    const s = setup({
      orders: [
        order({
          pricing: {
            ...order().pricing,
            discountType: 'fixed',
            discountValue: 15,
            discountAmount: 15,
            total: 85,
          },
          balanceDue: 85,
          discountsApplied: [
            { id: 'd-1', type: 'fixed', value: 10, amount: 10 },
            {
              id: 'd-2',
              type: 'fixed',
              value: 5,
              amount: 5,
              reason: 'offline_price_adjustment',
            },
          ],
        }),
      ],
    });
    await s.service.applyDiscount(
      'r-1',
      'o-1',
      'u-mgr',
      { type: 'fixed', value: 20 } as never,
      MANAGER,
    );
    const o = s.find();
    expect(o.pricing).toMatchObject({ discountAmount: 20, total: 80 });
    expect(o.discountsApplied).toEqual([
      { id: expect.any(String), type: 'fixed', value: 20, amount: 20 },
    ]);
  });

  it('CH-FX2: a discount that takes nothing off (a ₹0 bill) keeps its line at amount 0, as the pricing keeps it', async () => {
    const s = setup({
      orders: [order({ items: [item('i-1', 0)] })],
    });
    await s.service.applyDiscount(
      'r-1',
      'o-1',
      'u-mgr',
      { type: 'percentage', value: 10 } as never,
      MANAGER,
    );
    const o = s.find();
    expect(o.pricing).toMatchObject({
      discountType: 'percentage',
      discountValue: 10,
      discountAmount: 0,
    });
    expect(o.discountsApplied).toEqual([
      { id: expect.any(String), type: 'percentage', value: 10, amount: 0 },
    ]);
  });

  it('a token with no actor: the approval is asked for with no cashier and refused', async () => {
    const s = setup({ approval: approvalRow() });
    const p = s.service.applyDiscount('r-1', 'o-1', 'u-1', {
      type: 'percentage',
      value: 30,
      managerApprovalToken: 'tok-1',
    } as never);
    await expect(p).rejects.toBeInstanceOf(ForbiddenException);
    await expect(p).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
    expect(s.db.client.managerApproval.findUnique).toHaveBeenCalledTimes(1);
    expect(s.approvals[0].usedAt).toBeNull();
    expect(s.find().discountsApplied).toEqual([]);
  });

  it('with line discounts: the approval is for one fixed figure over both', async () => {
    const s = setup({
      orders: [
        order({
          items: [
            item('i-1', 100, {
              lineDiscount: { type: 'fixed', value: 10, amount: 10 },
            }),
          ],
          pricing: {
            subtotal: 90,
            lineDiscountAmount: 10,
            discountAmount: 0,
            total: 90,
            taxContext: FLAT,
          },
          balanceDue: 90,
        }),
      ],
      // 10 + 15 % of 90 = 23.5, approved as a fixed 23.5 capped at 23.5.
      approval: approvalRow({
        discountType: 'fixed',
        discountValue: 23.5,
        maxAmount: 23.5,
      }),
    });
    await s.service.applyDiscount(
      'r-1',
      'o-1',
      'u-staff',
      {
        type: 'percentage',
        value: 15,
        reason: 'r',
        managerApprovalToken: 'tok-1',
      } as never,
      STAFF,
    );
    const o = s.find();
    expect(s.approvals[0].usedOnOrderId).toBe('o-1');
    expect(o.pricing).toMatchObject({
      subtotal: 90,
      discountType: 'percentage',
      discountValue: 15,
      discountAmount: 13.5,
      total: 76.5,
    });
    expect(o.discountsApplied[0]).toMatchObject({
      type: 'percentage',
      value: 15,
      amount: 13.5,
      approvedBy: 'u-mgr',
    });
  });

  it('with line discounts: an approval capped below the combined figure is refused', async () => {
    const s = setup({
      orders: [
        order({
          items: [
            item('i-1', 100, {
              lineDiscount: { type: 'fixed', value: 10, amount: 10 },
            }),
          ],
        }),
      ],
      approval: approvalRow({
        discountType: 'fixed',
        discountValue: 23.5,
        maxAmount: 20,
      }),
    });
    await expect(
      s.service.applyDiscount(
        'r-1',
        'o-1',
        'u-staff',
        {
          type: 'percentage',
          value: 15,
          managerApprovalToken: 'tok-1',
        } as never,
        STAFF,
      ),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_AMOUNT_EXCEEDED' },
    });
  });

  it('with line discounts: the order discount range is checked on the net subtotal', async () => {
    const s = setup({
      orders: [
        order({
          items: [
            item('i-1', 100, {
              lineDiscount: { type: 'fixed', value: 10, amount: 10 },
            }),
          ],
        }),
      ],
    });
    await expect(
      s.service.applyDiscount(
        'r-1',
        'o-1',
        'u-mgr',
        { type: 'fixed', value: 95 } as never,
        MANAGER,
      ),
    ).rejects.toThrow('A fixed discount (95) cannot exceed the subtotal (90)');
  });

  it('an order whose discountsApplied is null gets one row', async () => {
    const s = setup({ orders: [order({ discountsApplied: null })] });
    const res = await s.service.applyDiscount(
      'r-1',
      'o-1',
      'u-mgr',
      { type: 'fixed', value: 12, reason: 'r', code: 'X' } as never,
      MANAGER,
    );
    expect(res).toEqual({
      message: 'Discount applied',
      order: expect.any(Object),
    });
    expect(s.find().discountsApplied).toEqual([
      {
        id: expect.any(String),
        code: 'X',
        type: 'fixed',
        value: 12,
        amount: 12,
        reason: 'r',
      },
    ]);
    expect(s.find().balanceDue).toBe(88);
    expect(s.gateway.emitOrderUpdated).toHaveBeenCalledTimes(1);
  });

  it('a command replayed while online: judged as online, audited with source online, committed', async () => {
    const s = setup();
    const ctx = offlineCtx({ online: true });
    await s.service.applyDiscount(
      'r-1',
      'o-1',
      'u-staff',
      { type: 'percentage', value: 10, reason: 'r' } as never,
      STAFF,
      ctx as never,
    );
    expect(ctx.commit).toHaveBeenCalledWith(s.db.client, { orderId: 'o-1' });
    expect(lastAudit(s.find()).details).toEqual({
      type: 'percentage',
      value: 10,
      amount: 10,
      source: 'online',
      capturedAt: '2026-10-01T09:30:00.000Z',
    });
    // Online, the STAFF cap still applies.
    await expect(
      s.service.applyDiscount(
        'r-1',
        'o-1',
        'u-staff',
        { type: 'percentage', value: 25 } as never,
        STAFF,
        offlineCtx({ online: true }) as never,
      ),
    ).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
  });

  it('a command captured offline within the STAFF cap: no approval, source offline', async () => {
    const s = setup();
    const ctx = offlineCtx();
    await s.service.applyDiscount(
      'r-1',
      'o-1',
      'u-staff',
      { type: 'fixed', value: 15, reason: 'r' } as never,
      STAFF,
      ctx as never,
    );
    expect(lastAudit(s.find()).details).toEqual({
      type: 'fixed',
      value: 15,
      amount: 15,
      source: 'offline',
      capturedAt: '2026-10-01T09:30:00.000Z',
    });
    expect(ctx.flags.size).toBe(0);
  });

  describe('captured offline above the STAFF cap', () => {
    const grantCtx = (over: Row = {}) =>
      offlineCtx({
        grantId: 'g-1',
        grantStaff: { caps: { discountPct: 20, discountMaxAmount: 1000 } },
        grant: {
          claims: {
            limits: {
              approveMaxPct: 50,
              approveMaxPerOrder: 2000,
              approvePerPeriod: 10000,
            },
          },
        },
        ...over,
      });
    const withSyncCommands = (s: ReturnType<typeof setup>, used = 0) => {
      s.db.client.syncCommand = {
        aggregate: jest.fn().mockResolvedValue({ _sum: { capAmount: used } }),
        findMany: jest.fn().mockResolvedValue([]),
      };
    };

    it("a manager's device-PIN approval: credited to them, audited as offline_device_pin", async () => {
      const s = setup();
      withSyncCommands(s);
      const ctx = grantCtx({
        approver: {
          userId: 'u-mgr',
          caps: { approveMaxPct: 50, approveMaxAmount: 1000 },
        },
      });
      await s.service.applyDiscount(
        'r-1',
        'o-1',
        'u-staff',
        { type: 'percentage', value: 30, reason: 'r' } as never,
        STAFF,
        ctx as never,
      );
      const o = s.find();
      expect(o.discountsApplied[0]).toMatchObject({
        type: 'percentage',
        value: 30,
        amount: 30,
        approvedBy: 'u-mgr',
      });
      expect(lastAudit(o).details).toEqual({
        type: 'percentage',
        value: 30,
        amount: 30,
        approvedBy: 'u-mgr',
        approval: 'offline_device_pin',
        source: 'offline',
        capturedAt: '2026-10-01T09:30:00.000Z',
      });
      expect((ctx as Row).cap).toEqual({
        bucket: 'discount_above_staff',
        amount: 30,
      });
      expect(ctx.flags.size).toBe(0);
    });

    it('outside every cap (a tampered device): applied anyway, flagged for the owner', async () => {
      const s = setup();
      withSyncCommands(s, 9990);
      const ctx = grantCtx();
      await s.service.applyDiscount(
        'r-1',
        'o-1',
        'u-staff',
        { type: 'percentage', value: 30, reason: 'r' } as never,
        STAFF,
        ctx as never,
      );
      expect(s.find().pricing).toMatchObject({ discountAmount: 30, total: 70 });
      expect(s.find().discountsApplied[0].approvedBy).toBeUndefined();
      expect([...ctx.flags]).toEqual(['discount_over_offline_cap']);
      expect(ctx.notes).toEqual({
        discountOverCap: { percent: 30, amount: 30, usedThisPeriod: 9990 },
      });
    });
  });

  it('a manager discount on a paid order: allowed, audited afterPayment, the excess flagged for refund', async () => {
    const s = setup({
      orders: [order({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [
        {
          id: 'p-1',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 100,
          status: 'completed',
          method: 'cash',
        },
      ],
    });
    const res = await s.service.applyDiscount(
      'r-1',
      'o-1',
      'u-mgr',
      { type: 'percentage', value: 10, reason: 'goodwill' } as never,
      MANAGER,
    );
    expect(res.refundDue).toBe(10);
    const o = s.find();
    expect(o.pricing.total).toBe(90);
    const discountEntry = o.auditTrail.find(
      (a: Row) => a.action === 'order.discount_applied',
    );
    expect(discountEntry.details).toEqual({
      type: 'percentage',
      value: 10,
      amount: 10,
      afterPayment: true,
    });
    expect(o.auditTrail.map((a: Row) => a.action)).toEqual([
      'order.discount_applied',
      'order.refund_required',
    ]);
    expect(s.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'order.refund_required',
        details: expect.objectContaining({
          refundDue: 10,
          total: 90,
          netPaid: 100,
        }),
      }),
    });
  });

  it('a STAFF discount on a paid order: 403 PAID_ORDER_EDIT_REQUIRES_MANAGER', async () => {
    const s = setup({
      orders: [order({ paymentStatus: 'paid', balanceDue: 0 })],
    });
    await expect(
      s.service.applyDiscount(
        'r-1',
        'o-1',
        'u-staff',
        { type: 'percentage', value: 5 } as never,
        STAFF,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PAID_ORDER_EDIT_REQUIRES_MANAGER' },
    });
  });

  it('a coupon line on the order: 409 COUPON_DISCOUNT_LOCKED before the cap', async () => {
    const s = setup({
      orders: [
        order({
          discountsApplied: [{ id: 'd', couponId: 'cp-1', amount: 20 }],
        }),
      ],
    });
    await expect(
      s.service.applyDiscount(
        'r-1',
        'o-1',
        'u-staff',
        { type: 'percentage', value: 50 } as never,
        STAFF,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'COUPON_DISCOUNT_LOCKED',
        message: 'A coupon is applied. Remove the coupon first.',
      },
    });
  });

  it('a closed order: 400', async () => {
    const s = setup({ orders: [order({ status: 'completed' })] });
    await expect(
      s.service.applyDiscount(
        'r-1',
        'o-1',
        'u-mgr',
        { type: 'percentage', value: 5 } as never,
        MANAGER,
      ),
    ).rejects.toThrow('Cannot modify a closed order');
  });
});
