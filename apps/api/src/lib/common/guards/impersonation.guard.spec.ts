import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import {
  impersonationDecision,
  isImpersonationControlPath,
} from 'src/lib/auth/impersonation-policy';
import { TenantContext } from 'src/lib/tenant/tenant-context';
import { withImpersonator } from 'src/lib/tenant/impersonation-audit-extension';
import { createImpersonationAuthMiddleware } from 'src/lib/auth/impersonation-auth.middleware';
import { ImpersonationGuard } from './impersonation.guard';

/**
 * Support access (platform-admin brief §9, D16, BE-PA-23): read-only by
 * default, money and credential routes always blocked in both modes, stop
 * and status answer after expiry, allowed writes audited and stamped.
 */

const NOW = Date.now();
const B = '/api/v1/business/biz-1';

describe('impersonationDecision', () => {
  it.each([
    ['GET', `${B}/orders`],
    ['GET', `${B}/billing/subscription`],
    ['GET', `${B}/billing/invoices`],
    ['GET', '/api/v1/account/impersonation'],
    ['HEAD', `${B}/menu`],
  ])('read mode allows %s %s', (method, url) => {
    expect(impersonationDecision(method, url, 'read')).toEqual({ allow: true });
  });

  it.each([
    ['POST', `${B}/orders`],
    ['PATCH', `${B}/menu/items/i-1`],
    ['DELETE', `${B}/tables/t-1`],
    ['PUT', `${B}/settings`],
  ])('read mode refuses %s %s', (method, url) => {
    expect(impersonationDecision(method, url, 'read')).toMatchObject({
      allow: false,
      code: 'IMPERSONATION_READ_ONLY',
    });
  });

  it('write mode allows ordinary writes', () => {
    expect(impersonationDecision('POST', `${B}/orders`, 'write')).toEqual({
      allow: true,
    });
    // Recording a payment is ordinary order work; deleting one is not.
    expect(impersonationDecision('POST', `${B}/payments`, 'write')).toEqual({
      allow: true,
    });
    expect(
      impersonationDecision('POST', `${B}/payments/split`, 'write'),
    ).toEqual({
      allow: true,
    });
  });

  it.each([
    ['POST', `${B}/billing/checkout`],
    ['POST', `${B}/billing/change-plan`],
    ['DELETE', `${B}/billing/change-plan/scheduled`],
    ['POST', `${B}/billing/cancel`],
    ['POST', `${B}/billing/portal`],
    ['PUT', `${B}/billing/billing-details`],
    ['POST', '/api/v1/subscription/checkout'],
    ['GET', `${B}/payment-credentials`],
    ['PUT', `${B}/payment-credentials/razorpay`],
    ['POST', `${B}/razorpay/connect`],
    ['POST', `${B}/payments/p-1/refund`],
    ['POST', `${B}/orders/o-1/refunds`],
    ['DELETE', `${B}/payments/p-1`],
    ['POST', `${B}/payouts`],
    ['GET', `${B}/api-keys`],
    ['POST', `${B}/api-keys`],
    ['DELETE', '/api/v1/users/me'],
    ['POST', '/api/v1/users/me/export'],
    ['POST', '/api/v1/users/me/cancel-deletion'],
    ['POST', '/api/auth/change-password'],
    ['POST', '/api/auth/two-factor/disable'],
    ['POST', '/api/auth/revoke-sessions'],
    ['GET', '/api/v1/admin/users'],
  ])('both modes always block %s %s', (method, url) => {
    for (const mode of ['read', 'write'] as const) {
      expect(impersonationDecision(method, url, mode)).toMatchObject({
        allow: false,
        code: 'IMPERSONATION_BLOCKED',
      });
    }
  });

  it('stop and status always answer, query strings ignored', () => {
    expect(isImpersonationControlPath('/api/v1/admin/impersonate/stop')).toBe(
      true,
    );
    expect(
      isImpersonationControlPath('/api/v1/account/impersonation?x=1'),
    ).toBe(true);
    expect(
      impersonationDecision('POST', '/api/v1/admin/impersonate/stop', 'read'),
    ).toEqual({
      allow: true,
    });
    expect(isImpersonationControlPath('/api/v1/admin/impersonate/stopx')).toBe(
      false,
    );
  });
});

function ctx(req: Record<string, unknown>): ExecutionContext {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function guardWith(row: Record<string, unknown> | null) {
  const prisma = {
    impersonationSession: { findUnique: jest.fn().mockResolvedValue(row) },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  return { guard: new ImpersonationGuard(prisma as never), prisma };
}

const openRow = (over: Record<string, unknown> = {}) => ({
  id: 'imp-1',
  adminUserId: 'u-admin',
  targetUserId: 'u-owner',
  mode: 'read',
  expiresAt: new Date(NOW + 20 * 60_000),
  endedAt: null,
  ...over,
});

const req = (method: string, url: string) => ({
  method,
  url,
  originalUrl: url,
  ip: '10.0.0.1',
  headers: { 'user-agent': 'jest' },
  session: { session: { id: 'sess-imp', impersonatedBy: 'u-admin' } },
});

describe('ImpersonationGuard', () => {
  it('ignores ordinary sessions without a lookup', async () => {
    const { guard, prisma } = guardWith(null);
    await expect(
      guard.canActivate(
        ctx({
          method: 'POST',
          url: `${B}/orders`,
          session: { session: { id: 's' } },
        }),
      ),
    ).resolves.toBe(true);
    expect(prisma.impersonationSession.findUnique).not.toHaveBeenCalled();
  });

  it('read mode: a write is 403 IMPERSONATION_READ_ONLY, a read passes with no audit', async () => {
    const { guard, prisma } = guardWith(openRow());
    await expect(
      guard.canActivate(ctx(req('GET', `${B}/orders`))),
    ).resolves.toBe(true);
    expect(prisma.platformAuditLog.create).not.toHaveBeenCalled();
    const err = await guard
      .canActivate(ctx(req('POST', `${B}/orders`)))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({
      code: 'IMPERSONATION_READ_ONLY',
    });
  });

  it('write mode still blocks money and credential routes', async () => {
    const { guard } = guardWith(openRow({ mode: 'write' }));
    const err = await guard
      .canActivate(ctx(req('POST', `${B}/payments/p-1/refund`)))
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'IMPERSONATION_BLOCKED' });
  });

  it('write mode: an allowed write is audited and stamps the tenant scope', async () => {
    const { guard, prisma } = guardWith(openRow({ mode: 'write' }));
    const r = req('PATCH', `${B}/menu/items/i-1`) as Record<string, unknown>;
    const store = { businessId: 'biz-1' } as {
      businessId: string;
      impersonatorId?: string;
    };
    await TenantContext.run(store, () => guard.canActivate(ctx(r)));
    expect(store.impersonatorId).toBe('u-admin');
    expect(r.impersonation).toEqual({
      id: 'imp-1',
      adminUserId: 'u-admin',
      targetUserId: 'u-owner',
      mode: 'write',
    });
    expect(prisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: 'u-admin',
        action: 'impersonation.write',
        businessId: 'biz-1',
        impersonationSessionId: 'imp-1',
        after: { method: 'PATCH', path: `${B}/menu/items/i-1` },
      }),
    });
  });

  it('expired: everything but stop and status is 403 IMPERSONATION_EXPIRED', async () => {
    const { guard } = guardWith(openRow({ expiresAt: new Date(NOW - 1000) }));
    const err = await guard
      .canActivate(ctx(req('GET', `${B}/orders`)))
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'IMPERSONATION_EXPIRED' });
    await expect(
      guard.canActivate(ctx(req('POST', '/api/v1/admin/impersonate/stop'))),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(ctx(req('GET', '/api/v1/account/impersonation'))),
    ).resolves.toBe(true);
  });

  it('a stopped (or unknown) support session is 401', async () => {
    for (const row of [null, openRow({ endedAt: new Date(NOW - 5000) })]) {
      const { guard } = guardWith(row);
      await expect(
        guard.canActivate(ctx(req('GET', `${B}/orders`))),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
  });
});

describe('withImpersonator (tenant audit rows)', () => {
  it('adds details.impersonatorId inside a stamped scope only', () => {
    const data = { action: 'menu.update', details: { itemId: 'i-1' } };
    expect(withImpersonator(data)).toBe(data);
    TenantContext.run(
      { businessId: 'biz-1', impersonatorId: 'u-admin' },
      () => {
        expect(withImpersonator(data)).toEqual({
          action: 'menu.update',
          details: { itemId: 'i-1', impersonatorId: 'u-admin' },
        });
        expect(withImpersonator({ action: 'x' })).toEqual({
          action: 'x',
          details: { impersonatorId: 'u-admin' },
        });
      },
    );
  });
});

describe('Better Auth middleware (/api/auth)', () => {
  function run(method: string, path: string, impersonatedBy: string | null) {
    const api = {
      getSession: jest.fn().mockResolvedValue({ session: { impersonatedBy } }),
    };
    const mw = createImpersonationAuthMiddleware(api);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    return new Promise<{ next: boolean; res: typeof res }>((resolve) => {
      mw(
        {
          method,
          path,
          headers: { cookie: 'better-auth.session_token=x' },
        } as never,
        res as never,
        () => resolve({ next: true, res }),
      );
      setTimeout(() => resolve({ next: false, res }), 20);
    });
  }

  it('refuses a support session changing sign-in settings', async () => {
    const r = await run('POST', '/change-password', 'u-admin');
    expect(r.next).toBe(false);
    expect(r.res.status).toHaveBeenCalledWith(403);
    expect(r.res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'IMPERSONATION_BLOCKED' }),
    );
  });

  it('lets reads, sign-out and ordinary sessions through', async () => {
    expect((await run('GET', '/get-session', 'u-admin')).next).toBe(true);
    expect((await run('POST', '/sign-out', 'u-admin')).next).toBe(true);
    expect((await run('POST', '/change-password', null)).next).toBe(true);
  });
});

describe('policy bypass attempts (tenant-isolation review)', () => {
  it.each([
    ['GET', `${B}/Payment-Credentials`],
    ['GET', '/API/V1/BUSINESS/biz-1/API-KEYS'],
    ['GET', `${B}/payment-credentials/`],
    ['GET', `/api/v1//business/biz-1//payment-credentials`],
    ['GET', `http://evil.test${B}/payment-credentials`],
    ['GET', `${B}/payment%2Dcredentials`],
    ['GET', `${B}/%50ayment-credentials?x=1`],
  ])('read mode still blocks %s %s', (method, url) => {
    expect(impersonationDecision(method, url, 'read')).toMatchObject({
      allow: false,
      code: 'IMPERSONATION_BLOCKED',
    });
  });

  it.each([
    ['POST', `${B}/Billing/Checkout`],
    ['POST', `${B}/payments/p-1/REFUND`],
    ['DELETE', `${B}/Payments/p-1/`],
  ])('write mode still blocks %s %s', (method, url) => {
    expect(impersonationDecision(method, url, 'write')).toMatchObject({
      code: 'IMPERSONATION_BLOCKED',
    });
  });

  it.each([
    ['DELETE', B],
    ['POST', `${B}/team/invite`],
    ['POST', `${B}/team/invitations/i-1/resend`],
    ['PATCH', `${B}/team/m-1/role`],
    ['PATCH', `${B}/team/m-1/permissions`],
    ['DELETE', `${B}/team/m-1`],
    ['POST', '/api/v1/franchise'],
    ['POST', '/api/v1/franchise/join'],
    ['POST', '/api/v1/franchise/transfers/accept'],
    ['POST', `${B}/brand/leave`],
    ['PATCH', `${B}/brand/hq-access`],
    ['POST', `${B}/brand/transfer`],
    ['POST', '/api/v1/invitations/accept'],
  ])(
    'write mode blocks access that outlives the session: %s %s',
    (method, url) => {
      expect(impersonationDecision(method, url, 'write')).toMatchObject({
        code: 'IMPERSONATION_BLOCKED',
      });
    },
  );

  it('team reads and shift clock-ins stay open in write mode', () => {
    expect(impersonationDecision('GET', `${B}/team`, 'write')).toEqual({
      allow: true,
    });
    expect(
      impersonationDecision('POST', `${B}/team/shifts/clock-in`, 'write'),
    ).toEqual({
      allow: true,
    });
  });

  it('read mode refuses a case-variant write too', () => {
    expect(impersonationDecision('post', `${B}/ORDERS`, 'read')).toMatchObject({
      code: 'IMPERSONATION_READ_ONLY',
    });
  });
});

describe('sockets from a support session', () => {
  it('are anonymous unless the support session is open and in time', async () => {
    const { resolveSocketUser, setSupportSessionCheck } =
      await import('src/lib/common/utils/socket-session.util');
    const api = {
      getSession: jest.fn().mockResolvedValue({
        user: { id: 'u-owner' },
        session: { id: 'sess-imp', impersonatedBy: 'u-admin' },
      }),
    };
    setSupportSessionCheck(null);
    expect(await resolveSocketUser(api, {})).toBeNull();
    setSupportSessionCheck(async () => false);
    expect(await resolveSocketUser(api, {})).toBeNull();
    setSupportSessionCheck(async (id) => id === 'sess-imp');
    expect(await resolveSocketUser(api, {})).toEqual({ id: 'u-owner' });
    // Ordinary sessions never ask.
    const check = jest.fn();
    setSupportSessionCheck(check);
    api.getSession.mockResolvedValueOnce({
      user: { id: 'u-2' },
      session: { id: 's' },
    });
    expect(await resolveSocketUser(api, {})).toEqual({ id: 'u-2' });
    expect(check).not.toHaveBeenCalled();
    setSupportSessionCheck(null);
  });
});

describe('Better Auth middleware fails closed', () => {
  it('a session lookup error refuses a write that carries a session cookie', async () => {
    const api = {
      getSession: jest.fn().mockRejectedValue(new Error('db down')),
    };
    const mw = createImpersonationAuthMiddleware(api);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    mw(
      {
        method: 'POST',
        path: '/change-password',
        headers: { cookie: 'better-auth.session_token=x' },
      } as never,
      res as never,
      next,
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(503);
  });
});
