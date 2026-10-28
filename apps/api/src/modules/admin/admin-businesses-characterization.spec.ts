import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { NON_MONEY_PAYMENT_METHODS } from '@ocopus/domain';
import {
  type Row,
  CTX,
  BARE,
  DAY,
  at,
  dec,
  makeService,
  type H,
  dataOf,
  order,
  expectHttp,
  platformRow,
  tenantRow,
  CLEARED_CLOSING,
  expectClosingColumns,
  businessFeaturesKey,
  delOrder,
  quietLogs,
  PRO_REF,
} from './admin-characterization.harness-spec';

/** CH-4a characterisation (see admin-characterization.harness-spec.ts). */

quietLogs();

// ── 1. getBusinessDetails ────────────────────────────────────────────────

const detailSub = (over: Row) => ({
  plan: PRO_REF,
  currentPeriodEnd: at(10 * DAY),
  trialEnd: null,
  compUntil: null,
  cancelAtPeriodEnd: false,
  createdAt: at(-DAY),
  endedAt: null,
  dodoSubscriptionId: null,
  razorpaySubscriptionId: null,
  recurringAmountPaise: 49900,
  ...over,
});

const detailBusiness = () => ({
  id: 'b-1',
  name: 'Cafe',
  status: 'active',
  businessUsers: [
    {
      id: 'm-1',
      role: 'manager',
      status: 'active',
      user: { id: 'u-1', name: 'Ravi', email: 'ravi@example.test' },
    },
    { id: 'm-2', role: 'staff', status: 'active', user: null },
  ],
  subscriptions: [
    detailSub({
      id: 's-old',
      status: 'canceled',
      source: 'dodo',
      dodoSubscriptionId: 'sub_1',
    }),
    detailSub({ id: 's-live', status: 'active', source: 'razorpay' }),
  ],
  _count: { orders: 3, payments: 2, tables: 1 },
});

async function loadDetails(h: H = makeService()) {
  h.prisma.business.findUnique.mockResolvedValue(detailBusiness());
  h.prisma.$queryRaw.mockResolvedValue([{ n: 42 }]);
  h.prisma.payment.groupBy.mockResolvedValue([
    { currency: 'INR', _sum: { amount: dec('1234.5') } },
    { currency: 'USD', _sum: { amount: null } },
  ]);
  const result = (await h.svc.getBusinessDetails('b-1', CTX)) as Row;
  return { h, result };
}

describe('getBusinessDetails', () => {
  it('returns null for a missing business and writes no audit row', async () => {
    const h = makeService();
    await expect(h.svc.getBusinessDetails('b-x', CTX)).resolves.toBeNull();
    expect(h.prisma.order.findMany).not.toHaveBeenCalled();
    expect(h.prisma.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('reads the business with capped members and subscriptions', async () => {
    const { h } = await loadDetails();
    expect(h.prisma.business.findUnique).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      select: expect.objectContaining({
        businessUsers: expect.objectContaining({ take: 100 }) as unknown,
        subscriptions: expect.objectContaining({
          take: 5,
          orderBy: { createdAt: 'desc' },
        }) as unknown,
      }) as Row,
    });
  });

  it('masks member emails', async () => {
    const { result } = await loadDetails();
    expect(result.businessUsers).toEqual([
      {
        id: 'm-1',
        role: 'manager',
        status: 'active',
        user: { id: 'u-1', name: 'Ravi', email: 'r•••@example.test' },
      },
      { id: 'm-2', role: 'staff', status: 'active', user: null },
    ]);
  });

  it('adds the catalog item count to _count', async () => {
    const { result } = await loadDetails();
    expect(result._count).toEqual({
      orders: 3,
      payments: 2,
      tables: 1,
      menuItems: 42,
    });
  });

  it('maps subscriptions and picks the live one', async () => {
    const { result } = await loadDetails();
    expect(result.liveSubscriptionId).toBe('s-live');
    expect(result.subscriptions).toEqual([
      {
        id: 's-old',
        status: 'canceled',
        source: 'dodo',
        plan: PRO_REF,
        currentPeriodEnd: at(10 * DAY),
        trialEnd: null,
        compUntil: null,
        cancelAtPeriodEnd: false,
        hasDodoSubscription: true,
        createdAt: at(-DAY),
        endedAt: null,
      },
      expect.objectContaining({ id: 's-live', hasDodoSubscription: false }),
    ]);
  });

  it('sums completed payments per currency, excluding non-money methods', async () => {
    const { h, result } = await loadDetails();
    expect(result.completedPayments).toEqual([
      { currency: 'INR', amount: '1234.50' },
      { currency: 'USD', amount: '0.00' },
    ]);
    expect(h.prisma.payment.groupBy).toHaveBeenCalledWith({
      by: ['currency'],
      where: {
        businessId: 'b-1',
        status: 'completed',
        deletedAt: null,
        method: { notIn: [...NON_MONEY_PAYMENT_METHODS] },
      },
      _sum: { amount: true },
    });
  });

  it('lists the 10 newest orders', async () => {
    const { h } = await loadDetails();
    expect(h.prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'b-1' },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    );
  });

  it('liveSubscriptionId is null without a live row', async () => {
    const h = makeService();
    h.prisma.business.findUnique.mockResolvedValue({
      ...detailBusiness(),
      subscriptions: [
        detailSub({ id: 's-x', status: 'expired', source: 'trial' }),
      ],
    });
    const result = (await h.svc.getBusinessDetails('b-1', CTX)) as Row;
    expect(result.liveSubscriptionId).toBeNull();
  });

  it('writes one admin.read.business platform row', async () => {
    const { h } = await loadDetails();
    expect(h.prisma.platformAuditLog.create).toHaveBeenCalledTimes(1);
    expect(h.prisma.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.read.business',
        targetType: 'business',
        targetId: 'b-1',
        businessId: 'b-1',
      }),
    );
  });
});

// ── 2. updateBusinessStatus ──────────────────────────────────────────────

function statusService(previous: Row | null) {
  const h = makeService();
  h.tx.business.findUnique.mockResolvedValue(previous);
  return h;
}
const prev = (over: Row = {}) => ({
  status: 'active',
  piiErasedAt: null,
  closingPurgeAfter: null,
  ...over,
});

describe('updateBusinessStatus', () => {
  it('locks the row FOR UPDATE inside the transaction before reading it', async () => {
    const h = statusService(prev());
    await h.svc.updateBusinessStatus('b-1', 'suspended', CTX);
    const [strings, ...values] = (h.tx.$queryRaw.mock.calls as unknown[][])[0];
    expect((strings as string[]).join('?')).toBe(
      'SELECT "id" FROM "businesses" WHERE "id" = ? FOR UPDATE',
    );
    expect(values).toEqual(['b-1']);
    expect(order(h.tx.$queryRaw)).toBeLessThan(order(h.tx.business.findUnique));
    expect(h.tx.business.findUnique).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      select: { status: true, piiErasedAt: true },
    });
  });

  it('throws NotFound for a missing business', async () => {
    const h = statusService(null);
    await expectHttp(
      h.svc.updateBusinessStatus('b-1', 'active', CTX),
      NotFoundException,
      { message: 'Business not found' },
    );
    expect(h.tx.business.update).not.toHaveBeenCalled();
  });

  it('refuses to restore an offboarded business (BUSINESS_CLOSING_ENDED)', async () => {
    const h = statusService(prev({ status: 'deleted', piiErasedAt: at(-DAY) }));
    await expectHttp(
      h.svc.updateBusinessStatus('b-1', 'active', CTX),
      ConflictException,
      {
        code: 'BUSINESS_CLOSING_ENDED',
        message:
          'This business was offboarded and its guest data erased; it cannot be restored.',
      },
    );
    expect(h.tx.business.update).not.toHaveBeenCalled();
  });

  it.each([
    ['active', prev()],
    ['suspended', prev({ status: 'suspended' })],
  ])('%s → deleted starts a closing period', async (_label, previous) => {
    const h = statusService(previous);
    const startedAt = Date.now();
    await h.svc.updateBusinessStatus('b-1', 'deleted', CTX);
    const data = dataOf(h.tx.business.update);
    expect(data.status).toBe('deleted');
    expectClosingColumns(data, startedAt);
  });

  // CH-4c: behaviour change. Before, the legacy and offboarded rows got a
  // fresh 30-day closing period; now an already-deleted business is left as
  // it is (no write, so `updatedAt`, the legacy closing clock, stays put).
  it.each([
    [
      'inside its closing period',
      prev({ status: 'deleted', closingPurgeAfter: at(5 * DAY) }),
    ],
    ['deleted before PR-3 (no purge date)', prev({ status: 'deleted' })],
    [
      'offboarded with no purge date',
      prev({ status: 'deleted', piiErasedAt: at(-DAY) }),
    ],
    [
      'offboarded with a past purge date',
      prev({
        status: 'deleted',
        piiErasedAt: at(-DAY),
        closingPurgeAfter: at(-2 * DAY),
      }),
    ],
  ])(
    'CH-4c: deleted → deleted %s keeps the row and starts no period',
    async (_label, previous) => {
      const h = statusService(previous);
      const result = (await h.svc.updateBusinessStatus(
        'b-1',
        'deleted',
        CTX,
      )) as Row;
      expect(h.tx.business.update).not.toHaveBeenCalled();
      expect(h.tx.business.findUniqueOrThrow).toHaveBeenCalledWith({
        where: { id: 'b-1' },
      });
      expect(result).toMatchObject({ id: 'b-1', status: 'deleted' });
      expect(JSON.stringify(result)).not.toContain('secret');
      expect(dataOf(h.tx.platformAuditLog.create)).toMatchObject({
        action: 'admin.business.status_update',
        before: { status: 'deleted' },
        after: { status: 'deleted' },
      });
    },
  );

  it.each(['active', 'suspended'])(
    'status %s clears the closing columns',
    async (status) => {
      const h = statusService(prev({ status: 'deleted' }));
      await h.svc.updateBusinessStatus('b-1', status, CTX);
      expect(h.tx.business.update).toHaveBeenCalledWith({
        where: { id: 'b-1' },
        data: { status, ...CLEARED_CLOSING },
      });
    },
  );

  it.each([
    ['with request context and reason', CTX, 'fraud'],
    ['without context or reason', BARE, undefined],
  ])('writes both audit rows %s', async (_label, ctx, reason) => {
    const h = statusService(prev());
    await h.svc.updateBusinessStatus('b-1', 'suspended', ctx, reason);
    expect(h.tx.auditLog.create).toHaveBeenCalledWith(
      tenantRow(
        {
          action: 'business.status_update',
          resourceId: 'b-1',
          businessId: 'b-1',
          details: { status: 'suspended', previousStatus: 'active' },
        },
        ctx,
      ),
    );
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow(
        {
          action: 'admin.business.status_update',
          targetType: 'business',
          targetId: 'b-1',
          businessId: 'b-1',
          reason: reason ?? null,
          before: { status: 'active' },
          after: { status: 'suspended' },
        },
        ctx,
      ),
    );
  });

  it('returns the row without settings secrets', async () => {
    const h = statusService(prev());
    const result = (await h.svc.updateBusinessStatus(
      'b-1',
      'suspended',
      CTX,
    )) as Row;
    expect(result).toMatchObject({ id: 'b-1', status: 'suspended' });
    expect(result.settings).toEqual({ tax: { gst: 5 } });
  });

  it('invalidates business access after the transaction', async () => {
    const h = statusService(prev());
    await h.svc.updateBusinessStatus('b-1', 'suspended', CTX);
    expect(delOrder(h, businessFeaturesKey)).toBeGreaterThan(
      order(h.tx.platformAuditLog.create),
    );
  });
});

// ── 3. adminUpdateBusiness ───────────────────────────────────────────────

function editService(
  current: Row | null = {
    address: { line1: 'MG Road', city: 'Pune' },
    contact: 'not-an-object',
  },
) {
  const h = makeService();
  h.tx.business.findUnique.mockResolvedValue(current);
  return h;
}

describe('adminUpdateBusiness', () => {
  it('merges address and contact into the stored objects', async () => {
    const h = editService();
    await h.svc.adminUpdateBusiness(
      'b-1',
      { address: { city: 'Mumbai' }, contact: { phone: '1' } },
      CTX,
    );
    expect(h.tx.business.findUnique).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      select: { address: true, contact: true },
    });
    expect(h.tx.business.update).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      data: {
        address: { line1: 'MG Road', city: 'Mumbai' },
        contact: { phone: '1' },
      },
    });
  });

  it('sets name and description only when defined', async () => {
    const h = editService();
    await h.svc.adminUpdateBusiness(
      'b-1',
      { name: 'New', description: undefined },
      CTX,
    );
    expect(dataOf(h.tx.business.update)).toEqual({ name: 'New' });
  });

  it('refuses an empty edit', async () => {
    const h = editService();
    await expectHttp(
      h.svc.adminUpdateBusiness('b-1', {}, CTX),
      BadRequestException,
      { message: 'No fields to update' },
    );
    expect(h.tx.auditLog.create).not.toHaveBeenCalled();
    expect(h.tx.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('throws NotFound for a missing business', async () => {
    const h = editService(null);
    await expectHttp(
      h.svc.adminUpdateBusiness('b-1', { name: 'x' }, CTX),
      NotFoundException,
      { message: 'Business not found' },
    );
  });

  it('writes both audit rows with the updated field names', async () => {
    const h = editService();
    await h.svc.adminUpdateBusiness(
      'b-1',
      { name: 'New', address: { city: 'Goa' } },
      BARE,
    );
    const updatedFields = ['name', 'address'];
    expect(h.tx.auditLog.create).toHaveBeenCalledWith(
      tenantRow(
        {
          businessId: 'b-1',
          action: 'admin.update_business',
          resourceId: 'b-1',
          details: { updatedFields },
        },
        BARE,
      ),
    );
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow(
        {
          action: 'admin.business.update',
          targetType: 'business',
          targetId: 'b-1',
          businessId: 'b-1',
          after: { updatedFields },
        },
        BARE,
      ),
    );
  });

  it('returns the row without secrets and invalidates access afterwards', async () => {
    const h = editService();
    const result = (await h.svc.adminUpdateBusiness(
      'b-1',
      { name: 'New' },
      CTX,
    )) as Row;
    expect(result.settings).toEqual({ tax: { gst: 5 } });
    expect(delOrder(h, businessFeaturesKey)).toBeGreaterThan(
      order(h.tx.platformAuditLog.create),
    );
  });
});

// ── 4. adminDeleteBusiness ───────────────────────────────────────────────

function deleteService(stored: Row | null) {
  const h = makeService();
  h.tx.business.findUnique.mockResolvedValue(stored);
  return h;
}

describe('adminDeleteBusiness', () => {
  // CH-4c: the read moved inside the transaction, behind FOR UPDATE.
  it('CH-4c: locks the row FOR UPDATE, then reads it, inside the transaction', async () => {
    const h = deleteService({ status: 'active' });
    await h.svc.adminDeleteBusiness('b-1', CTX);
    const [strings, ...values] = (h.tx.$queryRaw.mock.calls as unknown[][])[0];
    expect((strings as string[]).join('?')).toBe(
      'SELECT "id" FROM "businesses" WHERE "id" = ? FOR UPDATE',
    );
    expect(values).toEqual(['b-1']);
    expect(order(h.tx.$queryRaw)).toBeLessThan(order(h.tx.business.findUnique));
    expect(h.tx.business.findUnique).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      select: { status: true },
    });
    // Outside the transaction only the access-cache lookup reads the row.
    const outside = (h.prisma.business.findUnique.mock.calls as Row[][]).map(
      ([a]) => a.select as Row,
    );
    expect(outside.some((select) => select?.status)).toBe(false);
  });

  it('throws NotFound and writes nothing', async () => {
    const h = deleteService(null);
    await expectHttp(h.svc.adminDeleteBusiness('b-1', CTX), NotFoundException, {
      message: 'Business not found',
    });
    expect(h.tx.business.update).not.toHaveBeenCalled();
    expect(h.tx.auditLog.create).not.toHaveBeenCalled();
    expect(h.cache.del).not.toHaveBeenCalled();
  });

  it('starts a closing period for a live business', async () => {
    const h = deleteService({ status: 'active' });
    const startedAt = Date.now();
    await h.svc.adminDeleteBusiness('b-1', CTX);
    const data = dataOf(h.tx.business.update);
    expect(data.status).toBe('deleted');
    expectClosingColumns(data, startedAt);
  });

  // CH-4c: behaviour change. A deleted business (closing, legacy or
  // offboarded) is no longer written: no new period, `updatedAt` kept.
  it('CH-4c: leaves an already-deleted business as it is, still audited', async () => {
    const h = deleteService({ status: 'deleted' });
    await h.svc.adminDeleteBusiness('b-1', CTX);
    expect(h.tx.business.update).not.toHaveBeenCalled();
    expect(dataOf(h.tx.platformAuditLog.create)).toMatchObject({
      action: 'admin.business.delete',
      before: { status: 'deleted' },
    });
  });

  it('writes both audit rows and invalidates access', async () => {
    const h = deleteService({ status: 'suspended' });
    await h.svc.adminDeleteBusiness('b-1', CTX);
    expect(h.tx.auditLog.create).toHaveBeenCalledWith(
      tenantRow({
        businessId: 'b-1',
        action: 'admin.delete_business',
        resourceId: 'b-1',
        details: { previousStatus: 'suspended' },
      }),
    );
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.business.delete',
        targetType: 'business',
        targetId: 'b-1',
        businessId: 'b-1',
        before: { status: 'suspended' },
        after: { status: 'deleted' },
      }),
    );
    expect(delOrder(h, businessFeaturesKey)).toBeGreaterThan(0);
  });
});

// ── 5. getUserDetails ────────────────────────────────────────────────────
