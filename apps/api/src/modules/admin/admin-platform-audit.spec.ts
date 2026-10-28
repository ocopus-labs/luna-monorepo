jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    Hook: noopDecorator,
    BeforeHook: noopDecorator,
    AfterHook: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));
jest.mock('src/modules/subscription', () => ({
  SubscriptionService: class {},
  BillingWebhookService: class {},
}));

import { AdminService, maskGstin } from './admin.service';
import { BulkBusinessAction } from './dto/bulk-business-action.dto';

/**
 * Platform audit and the phase-A admin P0s (platform-admin brief §8,
 * BE-PA-01/02/03/04): every admin mutation writes its platform audit row
 * inside the transaction that makes the change; role changes can't escalate
 * or lock the platform out; bulk actions survive one bad item; a password
 * reset sends a code and never returns a password.
 */

const CTX = { adminId: 'admin-1', ipAddress: '10.0.0.1', userAgent: 'jest' };

function makeCache() {
  const store = new Map<string, unknown>();
  return {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
    del: jest.fn((k: string) => {
      store.delete(k);
      return Promise.resolve();
    }),
  };
}

/**
 * The root client and a separate `tx`: an audit row written through `tx`
 * (not the root client) is the proof it shares the action's transaction.
 */
function makeService(tx: Record<string, any>, root: Record<string, any> = {}) {
  const prisma: Record<string, any> = {
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    franchiseUser: { findMany: jest.fn().mockResolvedValue([]) },
    business: { findMany: jest.fn().mockResolvedValue([]) },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    ...root,
    $transaction: jest.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  };
  const betterAuth = {
    api: { requestPasswordResetEmailOTP: jest.fn().mockResolvedValue({}) },
  };
  const service = new AdminService(
    prisma as never,
    makeCache() as never,
    betterAuth as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, prisma, betterAuth };
}

describe('updateUserGlobalRole (BE-PA-03)', () => {
  const tx = () => ({
    user: {
      findUnique: jest.fn().mockResolvedValue({ role: 'user' }),
      count: jest.fn().mockResolvedValue(2),
      update: jest.fn().mockResolvedValue({ id: 'u-1', role: 'super_admin' }),
    },
    session: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
  });

  it('writes the audit row inside the transaction and revokes sessions', async () => {
    const t = tx();
    const { service, prisma } = makeService(t);

    await service.updateUserGlobalRole('u-1', 'super_admin', CTX);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(t.session.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
    });
    expect(t.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: 'admin-1',
        action: 'admin.user.update_role',
        targetType: 'user',
        targetId: 'u-1',
        before: { role: 'user' },
        after: { role: 'super_admin', sessionsRevoked: 2 },
        ip: '10.0.0.1',
      }),
    });
    // Not through the root client: the row commits with the change.
    expect(prisma.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('refuses to change your own role', async () => {
    const t = tx();
    const { service, prisma } = makeService(t);
    await expect(
      service.updateUserGlobalRole('admin-1', 'user', CTX),
    ).rejects.toMatchObject({ response: { code: 'ROLE_CHANGE_SELF' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses to demote the last super admin', async () => {
    const t = tx();
    t.user.findUnique.mockResolvedValue({ role: 'super_admin' });
    t.user.count.mockResolvedValue(1);
    const { service } = makeService(t);
    await expect(
      service.updateUserGlobalRole('u-2', 'user', CTX),
    ).rejects.toMatchObject({ response: { code: 'LAST_SUPER_ADMIN' } });
    expect(t.user.update).not.toHaveBeenCalled();
    expect(t.platformAuditLog.create).not.toHaveBeenCalled();
  });
});

describe('bulkBusinessAction (BE-PA-02)', () => {
  it('one transaction per business: a failing item is listed, the rest go through', async () => {
    const t = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      business: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(
            where.id === 'b-missing'
              ? null
              : { status: 'active', piiErasedAt: null },
          ),
        ),
        update: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const { service, prisma } = makeService(t, {
      business: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest
          .fn()
          .mockResolvedValue({ slug: 's', franchiseId: null }),
      },
    });

    const result = await service.bulkBusinessAction(
      { ids: ['b-1', 'b-missing', 'b-3'], action: BulkBusinessAction.SUSPEND },
      CTX,
    );

    expect(result.processed).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.failures).toEqual([
      { id: 'b-missing', reason: expect.any(String) },
    ]);
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    expect(t.platformAuditLog.create).toHaveBeenCalledTimes(2);
    expect(t.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.business.bulk_suspend',
        businessId: 'b-3',
        before: { status: 'active' },
        after: { status: 'suspended' },
      }),
    });
  });

  // CH-4c: the bulk path follows the single status change's closing rules.
  function bulkWorld(previous: Record<string, unknown>) {
    const t = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      business: {
        findUnique: jest.fn().mockResolvedValue(previous),
        update: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const { service } = makeService(t, {
      business: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest
          .fn()
          .mockResolvedValue({ slug: 's', franchiseId: null }),
      },
    });
    return { t, service };
  }

  it('CH-4c: bulk activate refuses an offboarded business (BUSINESS_CLOSING_ENDED)', async () => {
    const { t, service } = bulkWorld({
      status: 'deleted',
      piiErasedAt: new Date('2026-09-01T00:00:00.000Z'),
    });
    const result = await service.bulkBusinessAction(
      { ids: ['b-1'], action: BulkBusinessAction.ACTIVATE },
      CTX,
    );
    expect(result).toMatchObject({
      processed: 0,
      failed: 1,
      failures: [{ id: 'b-1', reason: expect.stringContaining('offboarded') }],
    });
    expect(t.business.update).not.toHaveBeenCalled();
    expect(t.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('CH-4c: bulk activate of a closing business ends its closing period, under a row lock', async () => {
    const { t, service } = bulkWorld({ status: 'deleted', piiErasedAt: null });
    await service.bulkBusinessAction(
      { ids: ['b-1'], action: BulkBusinessAction.ACTIVATE },
      CTX,
    );
    const [strings] = t.$queryRaw.mock.calls[0] as [string[]];
    expect(strings.join('?')).toContain('FOR UPDATE');
    expect(t.business.update).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      data: {
        status: 'active',
        closingRequestedAt: null,
        closingRequestedBy: null,
        closingSource: null,
        closingPurgeAfter: null,
      },
    });
  });
});

describe('adminSendPasswordResetCode (BE-PA-04)', () => {
  it('sends the email-OTP reset code and returns no password', async () => {
    const { service, betterAuth, prisma } = makeService(
      {},
      {
        user: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ id: 'u-1', email: 'owner@x.test' }),
        },
        account: { findFirst: jest.fn().mockResolvedValue({ id: 'acc-1' }) },
      },
    );

    const result = await service.adminSendPasswordResetCode('u-1', CTX);

    expect(betterAuth.api.requestPasswordResetEmailOTP).toHaveBeenCalledWith({
      body: { email: 'owner@x.test' },
    });
    expect(result).toEqual({ message: 'Reset code sent' });
    expect(JSON.stringify(result)).not.toMatch(/password/i);
    const [[row]] = prisma.platformAuditLog.create.mock.calls as [
      [{ data: Record<string, unknown> }],
    ];
    expect(row.data.action).toBe('admin.user.send_reset_code');
    // PII-free: the email isn't in the audit row.
    expect(JSON.stringify(row)).not.toContain('owner@x.test');
  });

  it('refuses a user without a password account', async () => {
    const { service, betterAuth } = makeService(
      {},
      {
        user: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ id: 'u-1', email: 'g@x.test' }),
        },
        account: { findFirst: jest.fn().mockResolvedValue(null) },
      },
    );
    await expect(
      service.adminSendPasswordResetCode('u-1', CTX),
    ).rejects.toThrow('password-based account');
    expect(betterAuth.api.requestPasswordResetEmailOTP).not.toHaveBeenCalled();
  });
});

describe('getAllSubscriptions (pa06)', () => {
  it('lists per business with the payer email masked and MRR from Dodo amounts', async () => {
    const row = {
      id: 's-1',
      businessId: 'b-1',
      billingUserId: 'u-1',
      planId: 'p-pro',
      status: 'active',
      source: 'dodo',
      recurringAmountPaise: 249900,
      billingInterval: 'month',
      currency: 'INR',
      currentPeriodEnd: new Date('2026-11-01T00:00:00Z'),
      trialEnd: null,
      compUntil: null,
      pastDueEndsAt: null,
      cancelAtPeriodEnd: false,
      dodoSubscriptionId: 'sub_1',
      createdAt: new Date('2026-10-01T00:00:00Z'),
      business: { id: 'b-1', name: 'Bandra', type: 'restaurant' },
      billingUser: { id: 'u-1', email: 'rohit.owner@example.com' },
      plan: { id: 'p-pro', slug: 'pro', displayName: 'Pro' },
    };
    const findMany = jest.fn().mockResolvedValue([row]);
    const { service } = makeService(
      {},
      {
        subscription: {
          findMany,
          count: jest.fn().mockResolvedValue(1),
        },
      },
    );

    const result = await service.getAllSubscriptions({ page: 1, limit: 20 });

    expect(result.total).toBe(1);
    const [out] = result.data;
    expect(out.payerEmailMasked).not.toContain('rohit.owner');
    expect(JSON.stringify(result)).not.toContain('rohit.owner@example.com');
    expect(out.businessName).toBe('Bandra');
    expect(out.mrrPaise).toBe(249900);
    expect(out.needsBusiness).toBe(false);
    // Live rows by default.
    const [[query]] = findMany.mock.calls as [
      [{ where: { AND: [{ status: unknown }] } }],
    ];
    expect(query.where.AND[0].status).toEqual({
      in: ['trialing', 'active', 'past_due', 'on_hold'],
    });
  });

  it('masks a GSTIN to its first two and last characters', () => {
    expect(maskGstin('27AAPFU0939F1ZV')).toBe('27' + '•'.repeat(12) + 'V');
    expect(maskGstin(null)).toBeNull();
  });
});
