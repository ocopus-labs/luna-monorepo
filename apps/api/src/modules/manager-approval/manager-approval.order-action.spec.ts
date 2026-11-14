// Manager approvals for order actions (QA P1-7): a void after the KOT
// (`void_after_kot`) or a cancel of a sent/paid order (`cancel_order`). The
// token is bound to the business, the cashier, the action and the order, is
// used once (a conditional updateMany only one caller wins), and can never
// stand in for a discount approval or the reverse.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ManagerApprovalService } from './manager-approval.service';
import {
  NO_DISCOUNT,
  consumeOrderActionApproval,
  findUsableManagerApproval,
  hashApprovalToken,
  type OrderActionApprovalRequest,
} from './manager-approval.tokens';

type Row = Record<string, any>;

const NOW = new Date('2026-10-20T10:00:00.000Z');
const LATER = new Date(NOW.getTime() + 2 * 60 * 1000);

/** The approval table as findUnique / updateMany see it. */
function approvalsDb(rows: Row[]) {
  const db = {
    managerApproval: {
      findUnique: jest.fn(({ where }: Row) =>
        Promise.resolve(
          rows.find((a) => a.tokenHash === where.tokenHash) ?? null,
        ),
      ),
      updateMany: jest.fn(({ where, data }: Row) => {
        const hit = rows.filter(
          (a) =>
            a.id === where.id &&
            a.businessId === where.businessId &&
            a.usedAt === null &&
            a.expiresAt > where.expiresAt.gt,
        );
        hit.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: hit.length });
      }),
    },
  };
  return db;
}

const actionRow = (overrides: Row = {}): Row => ({
  id: 'ap-1',
  businessId: 'r-1',
  approverMemberId: 'bu-mgr',
  approverUserId: 'u-mgr',
  requestedByUserId: 'u-staff',
  action: 'void_after_kot',
  ...NO_DISCOUNT,
  orderId: 'o-1',
  itemId: 'it-chai',
  tokenHash: hashApprovalToken('tok-1'),
  expiresAt: LATER,
  usedAt: null,
  usedOnOrderId: null,
  maxAmount: null,
  ...overrides,
});

const req = (
  overrides: Partial<OrderActionApprovalRequest> = {},
): OrderActionApprovalRequest => ({
  businessId: 'r-1',
  token: 'tok-1',
  requestedByUserId: 'u-staff',
  action: 'void_after_kot',
  orderId: 'o-1',
  itemId: 'it-chai',
  ...overrides,
});

const codeOf = (err: any) => err?.getResponse?.()?.code;

describe('consumeOrderActionApproval', () => {
  it('a matching token is used once: returns the approver, marks usedAt and usedOnOrderId', async () => {
    const rows = [actionRow()];
    const db = approvalsDb(rows);
    const grant = await consumeOrderActionApproval(db as never, req(), NOW);
    expect(grant).toEqual({
      id: 'ap-1',
      approverUserId: 'u-mgr',
      approverMemberId: 'bu-mgr',
    });
    expect(rows[0].usedAt).toEqual(NOW);
    expect(rows[0].usedOnOrderId).toBe('o-1');
    // Looked up by the token's hash, never the raw token.
    expect(db.managerApproval.findUnique).toHaveBeenCalledWith({
      where: { tokenHash: hashApprovalToken('tok-1') },
    });
  });

  it('the use is a conditional updateMany, scoped to the business, unused and unexpired', async () => {
    const db = approvalsDb([actionRow()]);
    await consumeOrderActionApproval(db as never, req(), NOW);
    expect(db.managerApproval.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'ap-1',
        businessId: 'r-1',
        usedAt: null,
        expiresAt: { gt: NOW },
      },
      data: { usedAt: NOW, usedOnOrderId: 'o-1' },
    });
  });

  it('a cancel_order token works for a cancel of its order', async () => {
    const db = approvalsDb([
      actionRow({ action: 'cancel_order', itemId: null }),
    ]);
    await expect(
      consumeOrderActionApproval(
        db as never,
        req({ action: 'cancel_order', itemId: undefined }),
        NOW,
      ),
    ).resolves.toMatchObject({ approverUserId: 'u-mgr' });
  });

  const refusals: Array<[string, Row, Partial<OrderActionApprovalRequest>]> = [
    ['an unknown token', {}, { token: 'nope' }],
    ['another business', {}, { businessId: 'r-2' }],
    ['another cashier', {}, { requestedByUserId: 'u-other' }],
    ['another action', {}, { action: 'cancel_order' }],
    ['another line of the same order', {}, { itemId: 'it-biryani' }],
    ['a void with no line named', {}, { itemId: undefined }],
    ['an old order-wide void token (no line)', { itemId: null }, {}],
    ['another order', {}, { orderId: 'o-2' }],
    ['an already used token', { usedAt: new Date(NOW.getTime() - 1) }, {}],
    ['an expired token', { expiresAt: NOW }, {}],
    [
      'a discount token',
      { action: 'discount', discountType: 'percentage', discountValue: 10 },
      {},
    ],
  ];

  it.each(refusals)(
    '%s: 403 MANAGER_APPROVAL_EXPIRED and nothing is used',
    async (_label, rowOverrides, reqOverrides) => {
      const rows = [actionRow(rowOverrides)];
      const usedBefore = rows[0].usedAt;
      const db = approvalsDb(rows);
      const err = await consumeOrderActionApproval(
        db as never,
        req(reqOverrides),
        NOW,
      ).catch((e) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect(codeOf(err)).toBe('MANAGER_APPROVAL_EXPIRED');
      expect(db.managerApproval.updateMany).not.toHaveBeenCalled();
      expect(rows[0].usedAt).toBe(usedBefore);
    },
  );

  it('a token bound to no order (orderId null) is refused for an order action', async () => {
    const db = approvalsDb([actionRow({ orderId: null })]);
    const err = await consumeOrderActionApproval(db as never, req(), NOW).catch(
      (e) => e,
    );
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_EXPIRED');
  });

  it('only one of two concurrent uses wins (the conditional write), the other is 403', async () => {
    const rows = [actionRow()];
    const db = approvalsDb(rows);
    // Both read the row before either writes: the conditional updateMany decides.
    const results = await Promise.allSettled([
      consumeOrderActionApproval(db as never, req(), NOW),
      consumeOrderActionApproval(db as never, req(), NOW),
    ]);
    expect(db.managerApproval.findUnique).toHaveBeenCalledTimes(2);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as
      PromiseRejectedResult | undefined;
    expect(codeOf(rejected?.reason)).toBe('MANAGER_APPROVAL_EXPIRED');
  });

  it('a second, sequential use of the same token is refused', async () => {
    const db = approvalsDb([actionRow()]);
    await consumeOrderActionApproval(db as never, req(), NOW);
    const err = await consumeOrderActionApproval(db as never, req(), NOW).catch(
      (e) => e,
    );
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_EXPIRED');
  });

  it('when the conditional write loses (count 0) it is 403, not a grant', async () => {
    const db = approvalsDb([actionRow()]);
    db.managerApproval.updateMany.mockResolvedValueOnce({ count: 0 } as never);
    const err = await consumeOrderActionApproval(db as never, req(), NOW).catch(
      (e) => e,
    );
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_EXPIRED');
  });
});

describe('findUsableManagerApproval refuses an order-action token for a discount', () => {
  it.each(['void_after_kot', 'cancel_order'])(
    '%s token presented as a discount approval: 403',
    async (action) => {
      // Even with the discount columns lined up with the request.
      const db = approvalsDb([
        actionRow({ action, discountType: 'none', discountValue: 0 }),
      ]);
      const err = await findUsableManagerApproval(
        db as never,
        {
          businessId: 'r-1',
          token: 'tok-1',
          requestedByUserId: 'u-staff',
          discount: { type: 'none' as never, value: 0 },
          orderId: 'o-1',
        },
        NOW,
      ).catch((e) => e);
      expect(codeOf(err)).toBe('MANAGER_APPROVAL_EXPIRED');
    },
  );
});

// ---------------------------------------------------------------------------
// ManagerApprovalService.approve with an order action, on small in-memory
// tables (the same shape as manager-approval.service.spec.ts).
// ---------------------------------------------------------------------------

/** o-1: 4 chai (part of it may be voided, CQ-8) and a biryani. */
const ORDER_O1 = {
  id: 'o-1',
  items: [
    { id: 'it-chai', quantity: 4 },
    { id: 'it-biryani', quantity: 1 },
  ],
};

function world() {
  const members: Row[] = [
    {
      id: 'bu-mgr',
      businessId: 'r-1',
      userId: 'u-mgr',
      role: 'manager',
      status: 'active',
      user: { name: 'Meera' },
    },
  ];
  const pins: Row[] = [];
  const approvals: Row[] = [];
  const audit: Row[] = [];
  const memberOf = (id: string) => members.find((m) => m.id === id)!;
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'gt' in v) return row[k] > v.gt;
      return row[k] === v;
    });
  const prisma: any = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ franchiseId: null }),
    },
    franchise: { findUnique: jest.fn().mockResolvedValue(null) },
    franchiseUser: { findFirst: jest.fn().mockResolvedValue(null) },
    businessUser: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(members.find((m) => matches(m, where)) ?? null),
      ),
    },
    order: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          where.businessId === 'r-1' && where.id === 'o-1' ? ORDER_O1 : null,
        ),
      ),
    },
    managerPin: {
      findUnique: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          pins.find((p) => p.businessUserId === where.businessUserId) ?? null,
        ),
      ),
      findFirst: jest.fn(({ where }: { where: Row }) => {
        const p = pins.find((x) => matches(x, where));
        return Promise.resolve(
          p ? { ...p, businessUser: memberOf(p.businessUserId) } : null,
        );
      }),
      upsert: jest.fn(({ create }: Row) => {
        pins.push({
          id: `pin-${pins.length + 1}`,
          failedAttempts: 0,
          lockedUntil: null,
          ...create,
          updatedAt: new Date(),
        });
        return Promise.resolve(pins[pins.length - 1]);
      }),
      update: jest.fn(({ where, data }: Row) => {
        const p = pins.find((x) => x.id === where.id)!;
        if (data.failedAttempts?.increment)
          p.failedAttempts += data.failedAttempts.increment;
        return Promise.resolve({ failedAttempts: p.failedAttempts });
      }),
      updateMany: jest.fn(({ where, data }: Row) => {
        const rows = pins.filter((p) => matches(p, where));
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      }),
    },
    managerApproval: {
      create: jest.fn(({ data }: Row) => {
        const row = {
          id: `ap-${approvals.length + 1}`,
          usedAt: null,
          usedOnOrderId: null,
          maxAmount: null,
          ...data,
        };
        approvals.push(row);
        return Promise.resolve(row);
      }),
      findUnique: jest.fn(({ where }: Row) =>
        Promise.resolve(
          approvals.find((a) => a.tokenHash === where.tokenHash) ?? null,
        ),
      ),
      updateMany: jest.fn(({ where, data }: Row) => {
        const rows = approvals.filter(
          (a) =>
            a.id === where.id &&
            a.businessId === where.businessId &&
            a.usedAt === null &&
            a.expiresAt > where.expiresAt.gt,
        );
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      }),
    },
  };
  const auditLog = {
    create: jest.fn((...args: unknown[]) => {
      audit.push({
        action: args[2],
        userId: args[1],
        entity: args[3],
        entityId: args[4],
        details: args[5],
      });
      return Promise.resolve();
    }),
  };
  const service = new ManagerApprovalService(prisma, auditLog as never);
  return { service, prisma, approvals, audit };
}

async function withPin() {
  const w = world();
  await w.service.setOwnPin('r-1', 'u-mgr', { pin: '2580' });
  w.audit.length = 0;
  return w;
}

describe('ManagerApprovalService.approve — order actions (QA P1-7)', () => {
  it.each(['void_after_kot', 'cancel_order'] as const)(
    '%s: stores the action, no discount (none / 0), the order; audited with the action',
    async (action) => {
      const { service, approvals, audit } = await withPin();
      const itemId = action === 'void_after_kot' ? 'it-chai' : undefined;
      const res = await service.approve('r-1', 'u-staff', {
        approverMemberId: 'bu-mgr',
        pin: '2580',
        action,
        orderId: 'o-1',
        ...(itemId && { itemId }),
      } as never);
      expect(res.approvalToken).toEqual(expect.any(String));
      expect(approvals).toHaveLength(1);
      expect(approvals[0]).toMatchObject({
        businessId: 'r-1',
        approverMemberId: 'bu-mgr',
        approverUserId: 'u-mgr',
        requestedByUserId: 'u-staff',
        action,
        discountType: 'none',
        discountValue: 0,
        orderId: 'o-1',
        itemId: itemId ?? null,
        tokenHash: hashApprovalToken(res.approvalToken),
      });
      // The raw token is never stored.
      expect(JSON.stringify(approvals[0])).not.toContain(res.approvalToken);
      expect(audit).toEqual([
        expect.objectContaining({
          action: 'manager_approval.granted',
          userId: 'u-mgr',
          entityId: approvals[0].id,
          details: {
            requestedBy: 'u-staff',
            action,
            orderId: 'o-1',
            ...(itemId && { itemId }),
          },
        }),
      ]);
    },
  );

  it('the issued token is usable once for that action on that order and line, by that cashier', async () => {
    const { service, prisma } = await withPin();
    const { approvalToken } = await service.approve('r-1', 'u-staff', {
      approverMemberId: 'bu-mgr',
      pin: '2580',
      action: 'void_after_kot',
      orderId: 'o-1',
      itemId: 'it-chai',
    } as never);
    const base = {
      businessId: 'r-1',
      token: approvalToken,
      requestedByUserId: 'u-staff',
      orderId: 'o-1',
      itemId: 'it-chai',
    };
    // Wrong action, then another line: refused and left unused.
    await expect(
      consumeOrderActionApproval(prisma, { ...base, action: 'cancel_order' }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
    await expect(
      consumeOrderActionApproval(prisma, {
        ...base,
        action: 'void_after_kot',
        itemId: 'it-biryani',
      }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
    await expect(
      consumeOrderActionApproval(prisma, { ...base, action: 'void_after_kot' }),
    ).resolves.toMatchObject({ approverUserId: 'u-mgr' });
    await expect(
      consumeOrderActionApproval(prisma, { ...base, action: 'void_after_kot' }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
  });

  it('an order-action token is refused as a discount approval (findUsableManagerApproval)', async () => {
    const { service, prisma } = await withPin();
    const { approvalToken } = await service.approve('r-1', 'u-staff', {
      approverMemberId: 'bu-mgr',
      pin: '2580',
      action: 'cancel_order',
      orderId: 'o-1',
    } as never);
    await expect(
      findUsableManagerApproval(prisma, {
        businessId: 'r-1',
        token: approvalToken,
        requestedByUserId: 'u-staff',
        discount: { type: 'fixed', value: 0 },
        orderId: 'o-1',
      }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
  });

  it.each(['void_after_kot', 'cancel_order'] as const)(
    '%s without orderId: 400, before the PIN is checked or anything is issued',
    async (action) => {
      const { service, prisma, approvals, audit } = await withPin();
      const err = await service
        .approve('r-1', 'u-staff', {
          approverMemberId: 'bu-mgr',
          pin: '2580',
          action,
        } as never)
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(approvals).toHaveLength(0);
      expect(audit).toHaveLength(0);
      expect(prisma.managerPin.findFirst).not.toHaveBeenCalled();
    },
  );

  it("an order action for another business's order is 404, nothing issued", async () => {
    const { service, approvals } = await withPin();
    await expect(
      service.approve('r-1', 'u-staff', {
        approverMemberId: 'bu-mgr',
        pin: '2580',
        action: 'void_after_kot',
        orderId: 'o-elsewhere',
        itemId: 'it-chai',
      } as never),
    ).rejects.toThrow('Order not found');
    expect(approvals).toHaveLength(0);
  });

  it('a void names one line of that order: missing, unknown or on a cancel is refused, nothing issued', async () => {
    const { service, approvals } = await withPin();
    const ask = (extra: Row) =>
      service
        .approve('r-1', 'u-staff', {
          approverMemberId: 'bu-mgr',
          pin: '2580',
          orderId: 'o-1',
          ...extra,
        } as never)
        .catch((e) => e);
    expect(await ask({ action: 'void_after_kot' })).toBeInstanceOf(
      BadRequestException,
    );
    expect(
      await ask({ action: 'cancel_order', itemId: 'it-chai' }),
    ).toBeInstanceOf(BadRequestException);
    expect(
      (await ask({ action: 'void_after_kot', itemId: 'it-naan' })).message,
    ).toBe('Order item not found');
    expect(approvals).toHaveLength(0);
  });

  it('CQ-8: a void of part of a line stores its quantity; the token voids exactly that many of that line', async () => {
    const { service, prisma, approvals, audit } = await withPin();
    const { approvalToken } = await service.approve('r-1', 'u-staff', {
      approverMemberId: 'bu-mgr',
      pin: '2580',
      action: 'void_after_kot',
      orderId: 'o-1',
      itemId: 'it-chai',
      quantity: 1,
    } as never);
    expect(approvals[0]).toMatchObject({
      discountType: 'none',
      discountValue: 0,
      approvedQuantity: 1,
    });
    expect(audit[0].details).toMatchObject({ itemId: 'it-chai', quantity: 1 });
    const base = {
      businessId: 'r-1',
      token: approvalToken,
      requestedByUserId: 'u-staff',
      orderId: 'o-1',
      itemId: 'it-chai',
      action: 'void_after_kot' as const,
    };
    for (const quantity of [undefined, 2]) {
      await expect(
        consumeOrderActionApproval(prisma, { ...base, quantity }),
      ).rejects.toMatchObject({
        response: { code: 'MANAGER_APPROVAL_EXPIRED' },
      });
    }
    await expect(
      consumeOrderActionApproval(prisma, { ...base, quantity: 1 }),
    ).resolves.toMatchObject({ approverUserId: 'u-mgr' });
  });

  it('CQ-8: a quantity on a cancel, or as many as the line holds, is refused, nothing issued', async () => {
    const { service, approvals } = await withPin();
    const ask = (extra: Row) =>
      service
        .approve('r-1', 'u-staff', {
          approverMemberId: 'bu-mgr',
          pin: '2580',
          orderId: 'o-1',
          ...extra,
        } as never)
        .catch((e) => e);
    expect(await ask({ action: 'cancel_order', quantity: 1 })).toBeInstanceOf(
      BadRequestException,
    );
    expect(
      await ask({ action: 'void_after_kot', itemId: 'it-chai', quantity: 4 }),
    ).toBeInstanceOf(BadRequestException);
    expect(approvals).toHaveLength(0);
  });

  it('a wrong PIN issues nothing for an order action', async () => {
    const { service, approvals } = await withPin();
    await expect(
      service.approve('r-1', 'u-staff', {
        approverMemberId: 'bu-mgr',
        pin: '9999',
        action: 'cancel_order',
        orderId: 'o-1',
      } as never),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_PIN_INVALID' } });
    expect(approvals).toHaveLength(0);
  });
});

describe('ManagerApprovalService.approve — the discount path is unchanged', () => {
  it('no action (default) with a discount: stored as a discount with its exact value', async () => {
    const { service, approvals, audit } = await withPin();
    await service.approve('r-1', 'u-staff', {
      approverMemberId: 'bu-mgr',
      pin: '2580',
      discount: { type: 'percentage', value: 30 },
    } as never);
    expect(approvals[0]).toMatchObject({
      action: 'discount',
      discountType: 'percentage',
      discountValue: 30,
      orderId: null,
    });
    expect(audit[0].details).toEqual({
      requestedBy: 'u-staff',
      action: 'discount',
      discountType: 'percentage',
      discountValue: 30,
    });
  });

  it('explicit action discount with an order: bound to it, and usable as a discount token', async () => {
    const { service, prisma, approvals } = await withPin();
    const { approvalToken } = await service.approve('r-1', 'u-staff', {
      approverMemberId: 'bu-mgr',
      pin: '2580',
      action: 'discount',
      discount: { type: 'fixed', value: 50 },
      orderId: 'o-1',
    } as never);
    expect(approvals[0]).toMatchObject({
      action: 'discount',
      discountType: 'fixed',
      discountValue: 50,
      orderId: 'o-1',
    });
    await expect(
      findUsableManagerApproval(prisma, {
        businessId: 'r-1',
        token: approvalToken,
        requestedByUserId: 'u-staff',
        discount: { type: 'fixed', value: 50 },
        orderId: 'o-1',
      }),
    ).resolves.toMatchObject({ approverUserId: 'u-mgr' });
    // …and never as an order action.
    await expect(
      consumeOrderActionApproval(prisma, {
        businessId: 'r-1',
        token: approvalToken,
        requestedByUserId: 'u-staff',
        action: 'void_after_kot',
        orderId: 'o-1',
      }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
  });

  it.each([undefined, 'discount'])(
    'action %s without a discount: 400, nothing issued',
    async (action) => {
      const { service, approvals } = await withPin();
      const err = await service
        .approve('r-1', 'u-staff', {
          approverMemberId: 'bu-mgr',
          pin: '2580',
          ...(action && { action }),
        } as never)
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(approvals).toHaveLength(0);
    },
  );
});
