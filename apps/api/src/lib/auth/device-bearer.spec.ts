import { DEVICE_LIMITS } from '@ocopus/domain';
import {
  DEVICE_ENROLL_HEADER,
  DEVICE_VERIFIED_HEADER,
  deviceEnrollStamp,
  deviceVerifiedStamp,
} from './device-auth';
import {
  createDeviceSessionBinder,
  deviceBearerHeaders,
  trustedOriginsFor,
} from './device-bearer';

const DEVICE = '3f0c5d8e-8a4b-4c1e-9a77-1d2e3f4a5b6c';
const COOKIE = 'better-auth.session_token';
const stamped = (extra: Record<string, string> = {}) =>
  new Headers({
    [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(DEVICE),
    ...extra,
  });

describe('deviceBearerHeaders', () => {
  const bound = jest.fn(async (token: string) =>
    token === 'tok'
      ? { deviceId: DEVICE }
      : token === 'web'
        ? { deviceId: null }
        : null,
  );

  it('leaves a browser request untouched (no stamp)', async () => {
    const h = new Headers({
      authorization: 'Bearer tok.sig',
      cookie: `${COOKIE}=web.sig`,
    });
    expect(await deviceBearerHeaders(h, COOKIE, bound)).toBeNull();
  });

  it('turns a device-bound token into the session cookie and drops other cookies', async () => {
    const out = await deviceBearerHeaders(
      stamped({
        authorization: 'Bearer tok.sig',
        cookie: `${COOKIE}=web.sig; other=1`,
      }),
      COOKIE,
      bound,
    );
    expect(out?.get('cookie')).toBe(
      `${COOKIE}=${encodeURIComponent('tok.sig')}`,
    );
    expect(out?.get('authorization')).toBeNull();
  });

  it('refuses a web (unbound) session replayed as a bearer, without falling back to cookies', async () => {
    const out = await deviceBearerHeaders(
      stamped({ authorization: 'Bearer web.sig', cookie: `${COOKIE}=web.sig` }),
      COOKIE,
      bound,
    );
    expect(out).not.toBeNull();
    expect(out?.get('cookie')).toBeNull();
  });

  it('refuses a session bound to another device, an unknown and an unsigned token', async () => {
    const other = jest.fn(async () => ({ deviceId: 'another-device' }));
    expect(
      (
        await deviceBearerHeaders(
          stamped({ authorization: 'Bearer tok.sig' }),
          COOKIE,
          other,
        )
      )?.get('cookie'),
    ).toBeNull();
    expect(
      (
        await deviceBearerHeaders(
          stamped({ authorization: 'Bearer nope.sig' }),
          COOKIE,
          bound,
        )
      )?.get('cookie'),
    ).toBeNull();
    const calls = bound.mock.calls.length;
    expect(
      (
        await deviceBearerHeaders(
          stamped({ authorization: 'Bearer tok' }),
          COOKIE,
          bound,
        )
      )?.get('cookie'),
    ).toBeNull();
    expect(bound.mock.calls.length).toBe(calls);
  });

  it('ignores a forged stamp', async () => {
    const h = new Headers({
      authorization: 'Bearer tok.sig',
      [DEVICE_VERIFIED_HEADER]: `${DEVICE}.forged`,
    });
    expect(await deviceBearerHeaders(h, COOKIE, bound)).toBeNull();
  });
});

describe('trustedOriginsFor', () => {
  const env = process.env.NATIVE_APP_ORIGINS;
  afterEach(() => {
    process.env.NATIVE_APP_ORIGINS = env;
  });

  it('adds native origins only for a device-stamped request', () => {
    process.env.NATIVE_APP_ORIGINS =
      'https://tauri.localhost,capacitor://localhost,*';
    const fn = trustedOriginsFor(['http://localhost:5173']);
    expect(fn(new Request('http://x/', { headers: {} }))).toEqual([
      'http://localhost:5173',
    ]);
    expect(fn(undefined)).toEqual(['http://localhost:5173']);
    expect(
      fn(
        new Request('http://x/', {
          headers: { [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(DEVICE) },
        }),
      ),
    ).toEqual([
      'http://localhost:5173',
      'https://tauri.localhost',
      'capacitor://localhost',
    ]);
  });
});

describe('createDeviceSessionBinder', () => {
  function prismaMock() {
    return {
      device: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
        count: jest.fn(),
        create: jest.fn(async ({ data }) => ({ id: 'new-personal', ...data })),
      },
      user: {
        findUnique: jest.fn(async () => ({ banned: false, banExpires: null })),
      },
      businessUser: { findFirst: jest.fn() },
      restaurant: { findUnique: jest.fn(async () => ({ franchiseId: null })) },
      franchise: { findUnique: jest.fn() },
      franchiseUser: { findFirst: jest.fn() },
    };
  }
  const ctx = (headers: Record<string, string>) => ({
    headers: new Headers(headers),
  });
  const shared = {
    id: DEVICE,
    kind: 'shared',
    restaurantId: 'biz-1',
    userId: null,
    revokedAt: null,
  };

  it('leaves a browser sign-in untouched', async () => {
    const prisma = prismaMock();
    const bind = createDeviceSessionBinder(prisma as never);
    expect(await bind({ userId: 'u1' }, ctx({}))).toBeUndefined();
    expect(prisma.device.findUnique).not.toHaveBeenCalled();
  });

  it('binds a member’s session to the shared device', async () => {
    const prisma = prismaMock();
    prisma.device.findUnique.mockResolvedValue(shared);
    prisma.businessUser.findFirst.mockResolvedValue({
      id: 'bu',
      role: 'staff',
      permissions: [],
    });
    const bind = createDeviceSessionBinder(prisma as never);
    const out = await bind(
      { userId: 'u1' },
      ctx({ [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(DEVICE) }),
    );
    expect(out?.data.deviceId).toBe(DEVICE);
    expect(prisma.businessUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', restaurantId: 'biz-1' }),
      }),
    );
  });

  it('refuses a non-member, a revoked device and a support session', async () => {
    const prisma = prismaMock();
    const bind = createDeviceSessionBinder(prisma as never);
    const c = ctx({ [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(DEVICE) });

    prisma.device.findUnique.mockResolvedValue(shared);
    prisma.businessUser.findFirst.mockResolvedValue(null);
    await expect(bind({ userId: 'u1' }, c)).rejects.toMatchObject({
      body: { code: 'DEVICE_SIGN_IN_FORBIDDEN' },
    });

    prisma.device.findUnique.mockResolvedValue({
      ...shared,
      revokedAt: new Date(),
    });
    await expect(bind({ userId: 'u1' }, c)).rejects.toMatchObject({
      body: { code: 'DEVICE_SIGN_IN_FORBIDDEN' },
    });

    await expect(
      bind({ userId: 'u1', impersonatedBy: 'admin' }, c),
    ).rejects.toMatchObject({
      body: { code: 'DEVICE_SIGN_IN_FORBIDDEN' },
    });
  });

  it('lets only its owner sign in on a personal device', async () => {
    const prisma = prismaMock();
    prisma.device.findUnique.mockResolvedValue({
      ...shared,
      kind: 'personal',
      restaurantId: null,
      userId: 'owner',
    });
    const bind = createDeviceSessionBinder(prisma as never);
    const c = ctx({ [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(DEVICE) });
    expect((await bind({ userId: 'owner' }, c))?.data.deviceId).toBe(DEVICE);
    await expect(bind({ userId: 'someone-else' }, c)).rejects.toMatchObject({
      body: { code: 'DEVICE_SIGN_IN_FORBIDDEN' },
    });
  });

  describe('personal enrolment', () => {
    const enrollment = {
      keyAlgorithm: 'ed25519' as const,
      publicKey: 'KEY',
      platform: 'android' as const,
      name: null,
      appVersion: '1.0.0',
    };
    const c = ctx({ [DEVICE_ENROLL_HEADER]: deviceEnrollStamp(enrollment) });

    it('creates the user’s personal device', async () => {
      const prisma = prismaMock();
      prisma.device.findFirst.mockResolvedValue(null);
      prisma.device.count.mockResolvedValue(0);
      const out = await createDeviceSessionBinder(prisma as never)(
        { userId: 'u1' },
        c,
      );
      expect(out?.data.deviceId).toBe('new-personal');
      expect(prisma.device.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            kind: 'personal',
            userId: 'u1',
            restaurantId: null,
            mode: null,
            name: 'Android phone',
            publicKey: 'KEY',
          }),
        }),
      );
    });

    it('reuses the live row for the same key', async () => {
      const prisma = prismaMock();
      prisma.device.findFirst.mockResolvedValue({ id: 'existing' });
      const out = await createDeviceSessionBinder(prisma as never)(
        { userId: 'u1' },
        c,
      );
      expect(out?.data.deviceId).toBe('existing');
      expect(prisma.device.create).not.toHaveBeenCalled();
      expect(prisma.device.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: 'u1',
            publicKey: 'KEY',
            revokedAt: null,
          }),
        }),
      );
    });

    it('stops at the per-user cap', async () => {
      const prisma = prismaMock();
      prisma.device.findFirst.mockResolvedValue(null);
      prisma.device.count.mockResolvedValue(
        DEVICE_LIMITS.maxPersonalDevicesPerUser,
      );
      await expect(
        createDeviceSessionBinder(prisma as never)({ userId: 'u1' }, c),
      ).rejects.toMatchObject({
        body: { code: 'DEVICE_LIMIT_REACHED' },
      });
    });
  });
});
