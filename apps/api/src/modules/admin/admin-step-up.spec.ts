import { Logger } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { assertStepUp, loadStepUp } from 'src/lib/auth/step-up';
import { AdminStepUpService } from './admin-step-up.service';
import { AdminTwoFactorGuard } from './admin-two-factor.guard';
import { AdminController } from './admin.controller';

/**
 * Step-up 2FA (platform-admin brief §8, D15): a 15-minute window after a
 * code re-entered on this session, required for granting super_admin,
 * impersonation write mode, plan price/product changes, maintenance on and
 * bulk actions over 10 rows; and 2FA required to use the console at all.
 */

const NOW = new Date('2026-10-20T10:00:00Z');

const stepUpPrisma = (verifiedAt: Date | null) => ({
  platformStepUp: {
    findUnique: jest.fn().mockResolvedValue(verifiedAt ? { verifiedAt } : null),
  },
});

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('assertStepUp', () => {
  it('passes inside 15 minutes and fails after, with STEP_UP_REQUIRED', async () => {
    await expect(
      assertStepUp(
        stepUpPrisma(new Date(NOW.getTime() - 14 * 60_000)),
        's',
        'x',
        NOW,
      ),
    ).resolves.toBeUndefined();
    await expect(
      assertStepUp(
        stepUpPrisma(new Date(NOW.getTime() - 15 * 60_000)),
        's',
        'x',
        NOW,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'STEP_UP_REQUIRED',
        details: { action: 'x', windowMinutes: 15 },
      },
    });
    await expect(
      assertStepUp(stepUpPrisma(null), 's', 'x', NOW),
    ).rejects.toMatchObject({
      response: { code: 'STEP_UP_REQUIRED' },
    });
    await expect(
      assertStepUp(stepUpPrisma(NOW), undefined, 'x', NOW),
    ).rejects.toMatchObject({
      response: { code: 'STEP_UP_REQUIRED' },
    });
  });

  it('loadStepUp reports the window end', async () => {
    const s = await loadStepUp(stepUpPrisma(NOW), 's', NOW);
    expect(s).toEqual({
      verified: true,
      verifiedAt: NOW,
      expiresAt: new Date(NOW.getTime() + 15 * 60_000),
    });
  });
});

function stepUpService(opts: { twoFactor: boolean; codeOk: boolean }) {
  const tx = {
    platformStepUp: { upsert: jest.fn().mockResolvedValue({}) },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma: any = {
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ twoFactorEnabled: opts.twoFactor }),
    },
    platformStepUp: {
      findUnique: jest.fn().mockResolvedValue({ verifiedAt: NOW }),
    },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  const verify = opts.codeOk
    ? jest.fn().mockResolvedValue({})
    : jest.fn().mockRejectedValue(new Error('INVALID_CODE'));
  const betterAuth = { api: { verifyTOTP: verify, verifyBackupCode: verify } };
  return {
    service: new AdminStepUpService(prisma, betterAuth as never),
    prisma,
    tx,
    verify,
  };
}

const CTX = { adminId: 'u-admin', sessionId: 'sess-1', ipAddress: '10.0.0.1' };

describe('AdminStepUpService.verify', () => {
  it('a valid TOTP stamps the session and audits', async () => {
    const t = stepUpService({ twoFactor: true, codeOk: true });
    await expect(
      t.service.verify(CTX, '123 456', {}, NOW),
    ).resolves.toMatchObject({
      verified: true,
    });
    expect(t.verify).toHaveBeenCalledWith(
      expect.objectContaining({ body: { code: '123456' } }),
    );
    expect(t.tx.platformStepUp.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sessionId: 'sess-1' },
        create: expect.objectContaining({ verifiedAt: NOW, method: 'totp' }),
      }),
    );
    expect(t.tx.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'admin.step_up' }),
    });
  });

  it('a wrong code is STEP_UP_INVALID, audited as failed, nothing stamped', async () => {
    const t = stepUpService({ twoFactor: true, codeOk: false });
    await expect(
      t.service.verify(CTX, 'ABCD-EFGH-12', {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'STEP_UP_INVALID' },
    });
    expect(t.prisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.step_up.failed',
        after: { method: 'backup_code' },
      }),
    });
    expect(t.tx.platformStepUp.upsert).not.toHaveBeenCalled();
  });

  it('without 2FA on there is no step-up', async () => {
    const t = stepUpService({ twoFactor: false, codeOk: true });
    await expect(
      t.service.verify(CTX, '123456', {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'ADMIN_TWO_FACTOR_REQUIRED' },
    });
    expect(t.verify).not.toHaveBeenCalled();
  });
});

describe('AdminTwoFactorGuard', () => {
  const ctx = {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({ session: { user: { id: 'u-admin' } } }),
    }),
  } as unknown as ExecutionContext;
  const guard = (twoFactor: boolean) =>
    new AdminTwoFactorGuard(
      {
        user: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ twoFactorEnabled: twoFactor }),
        },
      } as never,
      new Reflector(),
    );
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('refuses a super admin without 2FA (ADMIN_TWO_FACTOR_REQUIRED)', async () => {
    await expect(guard(false).canActivate(ctx)).rejects.toMatchObject({
      response: { code: 'ADMIN_TWO_FACTOR_REQUIRED' },
    });
    await expect(guard(true).canActivate(ctx)).resolves.toBe(true);
  });

  it('ADMIN_REQUIRE_2FA=false is honoured outside production only', async () => {
    process.env.ADMIN_REQUIRE_2FA = 'false';
    process.env.NODE_ENV = 'development';
    await expect(guard(false).canActivate(ctx)).resolves.toBe(true);
    process.env.NODE_ENV = 'production';
    await expect(guard(false).canActivate(ctx)).rejects.toMatchObject({
      response: { code: 'ADMIN_TWO_FACTOR_REQUIRED' },
    });
  });
});

describe('AdminController step-up gates', () => {
  function controller() {
    const stepUp = {
      require: jest.fn().mockRejectedValue(
        Object.assign(new Error('step-up'), {
          response: { code: 'STEP_UP_REQUIRED' },
        }),
      ),
    };
    const admin = {
      updateUserGlobalRole: jest
        .fn()
        .mockResolvedValue({ id: 'u', role: 'user' }),
      bulkBusinessAction: jest.fn().mockResolvedValue({ processed: 1 }),
      bulkUserAction: jest.fn().mockResolvedValue({ processed: 1 }),
      createPlanVersion: jest.fn(),
      updatePlan: jest.fn().mockResolvedValue({}),
    };
    const maintenance = {
      setState: jest
        .fn()
        .mockResolvedValue({ on: false, message: null, until: null }),
      getState: jest.fn(),
    };
    const c = new AdminController(
      admin as never,
      {} as never,
      stepUp as never,
      {} as never,
      maintenance as never,
      {} as never,
    );
    return { c, stepUp, admin, maintenance };
  }
  const session = {
    user: { id: 'u-admin', email: 'a@x.test' },
    session: { id: 'sess-1' },
  };
  const req = { ip: '1.1.1.1', headers: {} } as never;
  const ids = (n: number) =>
    Array.from(
      { length: n },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );

  it('granting super_admin needs step-up; demoting does not', async () => {
    const t = controller();
    await expect(
      t.c.updateUserRole(
        'u-2',
        { role: 'super_admin', reason: 'On-call admin' },
        session as never,
        req,
      ),
    ).rejects.toMatchObject({ response: { code: 'STEP_UP_REQUIRED' } });
    expect(t.admin.updateUserGlobalRole).not.toHaveBeenCalled();
    await t.c.updateUserRole(
      'u-2',
      { role: 'user', reason: 'Left the team' },
      session as never,
      req,
    );
    expect(t.admin.updateUserGlobalRole).toHaveBeenCalled();
  });

  it('turning maintenance on needs step-up; off does not', async () => {
    const t = controller();
    await expect(
      t.c.setMaintenance({ on: true, message: 'x' }, session as never, req),
    ).rejects.toMatchObject({ response: { code: 'STEP_UP_REQUIRED' } });
    expect(t.maintenance.setState).not.toHaveBeenCalled();
    await t.c.setMaintenance({ on: false }, session as never, req);
    expect(t.maintenance.setState).toHaveBeenCalled();
  });

  it('bulk actions over 10 rows need step-up; 10 do not', async () => {
    const t = controller();
    await t.c.bulkBusinessAction(
      { ids: ids(10), action: 'suspend' } as never,
      session as never,
      req,
    );
    expect(t.stepUp.require).not.toHaveBeenCalled();
    await expect(
      t.c.bulkUserAction(
        { ids: ids(11), action: 'ban' } as never,
        session as never,
        req,
      ),
    ).rejects.toMatchObject({ response: { code: 'STEP_UP_REQUIRED' } });
    expect(t.admin.bulkUserAction).not.toHaveBeenCalled();
  });

  it('plan price/product edits and new versions need step-up; a name edit does not', async () => {
    const t = controller();
    await expect(
      t.c.updatePlan(
        'p',
        { priceMonthly: 999 } as never,
        session as never,
        req,
      ),
    ).rejects.toMatchObject({ response: { code: 'STEP_UP_REQUIRED' } });
    await expect(
      t.c.createPlanVersion(
        'p',
        { dodoProductId: 'pdt_x', reason: 'new price' } as never,
        session as never,
        req,
      ),
    ).rejects.toMatchObject({ response: { code: 'STEP_UP_REQUIRED' } });
    await t.c.updatePlan(
      'p',
      { displayName: 'Pro' } as never,
      session as never,
      req,
    );
    expect(t.admin.updatePlan).toHaveBeenCalled();
  });
});
