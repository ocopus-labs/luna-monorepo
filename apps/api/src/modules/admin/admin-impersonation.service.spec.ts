import { Logger } from '@nestjs/common';
import { AdminImpersonationService } from './admin-impersonation.service';
import {
  signSessionToken,
  verifySessionCookie,
} from 'src/lib/auth/session-cookie';

/**
 * Impersonation rebuilt (platform-admin brief §9, D16, BE-PA-23): reason
 * required, read-only default, write mode behind step-up, a proper Better
 * Auth session with `impersonatedBy`, one open session per admin, the target
 * notified, and a stop that only restores a still-valid super admin.
 */

const NOW = new Date('2026-10-20T10:00:00Z');
const SECRET = 'test-secret-value';
const ADMIN = {
  adminId: 'u-admin',
  sessionId: 'sess-admin',
  ipAddress: '10.0.0.1',
  userAgent: 'jest',
};

function setup(
  opts: {
    target?: Record<string, unknown> | null;
    open?: Array<Record<string, unknown>>;
    liveSessions?: string[];
    stepUpAt?: Date | null;
    impRow?: Record<string, unknown> | null;
    adminSession?: Record<string, unknown> | null;
  } = {},
) {
  const tx: any = {
    impersonationSession: {
      findMany: jest.fn().mockResolvedValue(opts.open ?? []),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn(async ({ data }: any) => ({ id: 'imp-new', ...data })),
    },
    session: {
      findUnique: jest.fn(async ({ where }: any) =>
        (opts.liveSessions ?? []).includes(where.id) ? { id: where.id } : null,
      ),
      create: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma: any = {
    user: {
      findUnique: jest.fn().mockResolvedValue(
        opts.target === undefined
          ? {
              id: 'u-owner',
              name: 'Asha Rao',
              email: 'asha@example.test',
              role: 'user',
              banned: false,
              banExpires: null,
              deletionRequestedAt: null,
            }
          : opts.target,
      ),
      findMany: jest.fn().mockResolvedValue([]),
    },
    platformStepUp: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          opts.stepUpAt ? { verifiedAt: opts.stepUpAt } : null,
        ),
    },
    impersonationSession: {
      findUnique: jest.fn().mockResolvedValue(opts.impRow ?? null),
    },
    session: {
      findUnique: jest.fn().mockResolvedValue(opts.adminSession ?? null),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    franchiseUser: { findMany: jest.fn().mockResolvedValue([]) },
    restaurant: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  const betterAuth = {
    instance: {
      $context: Promise.resolve({
        secret: SECRET,
        authCookies: {
          sessionToken: {
            name: 'better-auth.session_token',
            attributes: {
              httpOnly: true,
              secure: false,
              sameSite: 'lax',
              path: '/',
            },
          },
        },
      }),
    },
  };
  const notices = { deliver: jest.fn().mockResolvedValue('suppressed') };
  const cache = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
  const service = new AdminImpersonationService(
    prisma,
    betterAuth as never,
    notices as never,
    cache as never,
  );
  return { service, prisma, tx, notices };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('start', () => {
  it('read mode: a Better Auth session with impersonatedBy, 30 min, reason audited, target notified', async () => {
    const t = setup();
    const r = await t.service.start(
      ADMIN,
      'u-owner',
      { reason: 'POS shows blank menu', mode: 'read' },
      NOW,
    );
    expect(r.mode).toBe('read');
    expect(r.expiresAt.toISOString()).toBe('2026-10-20T10:30:00.000Z');
    expect(t.tx.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u-owner',
        impersonatedBy: 'u-admin',
        token: r.sessionToken,
        expiresAt: r.expiresAt,
      }),
    });
    expect(t.tx.impersonationSession.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        adminUserId: 'u-admin',
        targetUserId: 'u-owner',
        adminSessionId: 'sess-admin',
        mode: 'read',
        reason: 'POS shows blank menu',
      }),
    });
    expect(t.tx.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.impersonation.start',
        reason: 'POS shows blank menu',
        impersonationSessionId: 'imp-new',
      }),
    });
    await new Promise((res) => setImmediate(res));
    expect(t.notices.deliver).toHaveBeenCalledWith(
      'support_access:imp-new',
      'u-owner',
      null,
      expect.any(Function),
      NOW,
    );
    const built = await t.notices.deliver.mock.calls[0][3]();
    expect(built.email).toBe('asha@example.test');
    expect(built.data.paragraphs.join(' ')).toContain('read-only');
  });

  it('duration is clamped to 60 minutes', async () => {
    const t = setup();
    const r = await t.service.start(
      ADMIN,
      'u-owner',
      { reason: 'x-ray', mode: 'read', durationMinutes: 600 },
      NOW,
    );
    expect(r.expiresAt.getTime() - NOW.getTime()).toBe(60 * 60_000);
  });

  it('write mode needs a step-up in the last 15 minutes', async () => {
    const stale = setup({ stepUpAt: new Date(NOW.getTime() - 16 * 60_000) });
    await expect(
      stale.service.start(
        ADMIN,
        'u-owner',
        { reason: 'Fix the menu', mode: 'write' },
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'STEP_UP_REQUIRED' } });
    expect(stale.tx.session.create).not.toHaveBeenCalled();

    const fresh = setup({ stepUpAt: new Date(NOW.getTime() - 5 * 60_000) });
    await expect(
      fresh.service.start(
        ADMIN,
        'u-owner',
        { reason: 'Fix the menu', mode: 'write' },
        NOW,
      ),
    ).resolves.toMatchObject({ mode: 'write' });
  });

  it.each([
    ['super_admin', { role: 'super_admin' }],
    ['banned', { banned: true, banExpires: null }],
    ['pending_deletion', { deletionRequestedAt: new Date('2026-10-01') }],
  ])('refuses a %s target', async (why, over) => {
    const t = setup({
      target: {
        id: 'u-x',
        name: 'X',
        email: 'x@example.test',
        role: 'user',
        banned: false,
        banExpires: null,
        deletionRequestedAt: null,
        ...over,
      },
    });
    await expect(
      t.service.start(ADMIN, 'u-x', { reason: 'help', mode: 'read' }, NOW),
    ).rejects.toMatchObject({
      response: {
        code: 'IMPERSONATION_TARGET_INVALID',
        details: { reason: why },
      },
    });
  });

  it('refuses yourself, and a missing reason', async () => {
    const t = setup({ target: { id: 'u-admin', role: 'user', banned: false } });
    await expect(
      t.service.start(ADMIN, 'u-admin', { reason: 'help', mode: 'read' }, NOW),
    ).rejects.toMatchObject({ response: { details: { reason: 'self' } } });
    await expect(
      setup().service.start(
        ADMIN,
        'u-owner',
        { reason: '   ', mode: 'read' },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('one open session per admin; a stale one (expired or session gone) is closed instead', async () => {
    const busy = setup({
      open: [
        {
          id: 'imp-old',
          impSessionId: 's-old',
          expiresAt: new Date(NOW.getTime() + 60_000),
        },
      ],
      liveSessions: ['s-old'],
    });
    await expect(
      busy.service.start(
        ADMIN,
        'u-owner',
        { reason: 'help', mode: 'read' },
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'IMPERSONATION_ACTIVE' } });

    const stale = setup({
      open: [
        {
          id: 'imp-old',
          impSessionId: 's-old',
          expiresAt: new Date(NOW.getTime() - 60_000),
        },
      ],
      liveSessions: ['s-old'],
    });
    await stale.service.start(
      ADMIN,
      'u-owner',
      { reason: 'help', mode: 'read' },
      NOW,
    );
    expect(stale.tx.impersonationSession.update).toHaveBeenCalledWith({
      where: { id: 'imp-old' },
      data: { endedAt: NOW, endReason: 'expired' },
    });
    expect(stale.tx.session.delete).toHaveBeenCalledWith({
      where: { id: 's-old' },
    });
  });
});

describe('stop', () => {
  const impRow = {
    id: 'imp-1',
    adminUserId: 'u-admin',
    targetUserId: 'u-owner',
    adminSessionId: 'sess-admin',
    impSessionId: 'sess-imp',
    expiresAt: new Date(NOW.getTime() + 10 * 60_000),
    endedAt: null,
  };
  const adminSession = (over: Record<string, unknown> = {}) => ({
    id: 'sess-admin',
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    user: { id: 'u-admin', role: 'super_admin', banned: false },
    ...over,
  });

  it('ends the session, keeps the row and restores the admin with a valid signed cookie', async () => {
    const t = setup({ impRow, adminSession: adminSession() });
    const cookie = signSessionToken('admin-token', SECRET);
    await expect(t.service.stop('sess-imp', cookie, {}, NOW)).resolves.toEqual({
      adminToken: 'admin-token',
    });
    expect(t.tx.session.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sess-imp' },
    });
    expect(t.tx.impersonationSession.update).toHaveBeenCalledWith({
      where: { id: 'imp-1' },
      data: { endedAt: NOW, endReason: 'stopped' },
    });
    expect(t.tx.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.impersonation.stop',
        after: { restored: true, expired: false },
      }),
    });
  });

  it.each([
    ['a forged admin cookie', 'admin-token.forged', adminSession()],
    [
      'a demoted admin',
      null,
      adminSession({ user: { id: 'u-admin', role: 'user', banned: false } }),
    ],
    [
      'an expired admin session',
      null,
      adminSession({ expiresAt: new Date(NOW.getTime() - 1) }),
    ],
    ['another session', null, adminSession({ id: 'sess-other' })],
  ])(
    'with %s it ends the support session but restores nothing',
    async (_, cookie, session) => {
      const t = setup({ impRow, adminSession: session });
      const value = cookie ?? signSessionToken('admin-token', SECRET);
      await expect(t.service.stop('sess-imp', value, {}, NOW)).resolves.toEqual(
        {
          adminToken: null,
        },
      );
      expect(t.tx.session.deleteMany).toHaveBeenCalled();
    },
  );

  it('a session that is not a support session is refused', async () => {
    const t = setup({ impRow: null });
    await expect(
      t.service.stop('sess-x', undefined, {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'NOT_IMPERSONATING' },
    });
  });
});

describe('session cookie signing', () => {
  it('matches better-call: token.base64(HMAC-SHA256) and verifies only an untampered value', async () => {
    const signed = signSessionToken('abc', SECRET);
    const { createHmac } = await import('crypto');
    expect(signed).toBe(
      `abc.${createHmac('sha256', SECRET).update('abc').digest('base64')}`,
    );
    expect(verifySessionCookie(signed, SECRET)).toBe('abc');
    expect(verifySessionCookie(signed, 'other-secret')).toBeNull();
    expect(verifySessionCookie('abc', SECRET)).toBeNull();
    expect(verifySessionCookie(undefined, SECRET)).toBeNull();
  });
});
