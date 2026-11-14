import { generateKeyPairSync } from 'crypto';
import { verifyOfflineGrant } from '@ocopus/domain';
import type { RequestDevice } from 'src/lib/auth/device-auth';
import {
  OFFLINE_GRANT_SIGNING_KEY_ENV,
  OFFLINE_GRANT_VERIFY_KEYS_ENV,
  loadOfflineGrantKeyring,
  type OfflineGrantKeyring,
} from 'src/lib/auth/offline-grant-keys';
import type { UserSession } from 'src/lib/common';
import { OfflineGrantService } from './offline-grant.service';

const BIZ = 'biz-1';
const DEV = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-10-15T10:00:00.000Z');

interface Member {
  userId: string;
  role: string;
  status?: string;
  name?: string | null;
  banned?: boolean;
}

function ring(): OfflineGrantKeyring {
  const { privateKey } = generateKeyPairSync('ed25519');
  return loadOfflineGrantKeyring(
    (n) =>
      n === OFFLINE_GRANT_SIGNING_KEY_ENV
        ? `test-k1:${privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')}`
        : undefined,
    true,
  );
}

function setup(
  opts: {
    members?: Member[];
    pins?: string[];
    device?: Record<string, unknown> | null;
    business?: Record<string, unknown> | null;
    keyring?: OfflineGrantKeyring;
    franchise?: { id: string; status: string; users: Member[] };
  } = {},
) {
  const members: Member[] = opts.members ?? [
    { userId: 'u-owner', role: 'restaurant_owner', name: 'Olivia Owner' },
    { userId: 'u-mgr', role: 'manager', name: 'Meera' },
    { userId: 'u-staff', role: 'staff', name: 'Sam' },
  ];
  let pins = [...(opts.pins ?? members.map((m) => m.userId))];
  const device =
    opts.device === undefined
      ? {
          id: DEV,
          mode: 'counter',
          seriesCode: 'A1',
          revokedAt: null,
          wipeRequestedAt: null,
        }
      : opts.device;
  const business =
    opts.business === undefined
      ? {
          status: 'active',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          settings: { versions: { tax: 3 } },
          address: { country: 'IN' },
          franchiseId: opts.franchise?.id ?? null,
        }
      : opts.business;
  const allUsers = [...members, ...(opts.franchise?.users ?? [])];
  const userRow = (id: string) => {
    const m = allUsers.find((x) => x.userId === id);
    return m
      ? {
          id,
          name: m.name ?? null,
          email: `${id}@example.in`,
          phone: '+919999999999',
          banned: m.banned ?? false,
          banExpires: null,
        }
      : null;
  };

  const prisma: any = {
    device: { findFirst: jest.fn(async () => device) },
    business: { findUnique: jest.fn(async () => business) },
    user: {
      findUnique: jest.fn(async ({ where }) => userRow(where.id)),
      findMany: jest.fn(async ({ where }) =>
        (where.id.in as string[]).map(userRow).filter(Boolean),
      ),
    },
    businessUser: {
      findFirst: jest.fn(async ({ where }) => {
        const m = members.find(
          (x) =>
            x.userId === where.userId &&
            where.businessId === BIZ &&
            (x.status ?? 'active') === 'active',
        );
        return m
          ? { id: `bu-${m.userId}`, role: m.role, permissions: [] }
          : null;
      }),
      findMany: jest.fn(async ({ where }) =>
        members
          .filter(
            (x) =>
              where.businessId === BIZ &&
              (where.userId.in as string[]).includes(x.userId) &&
              (x.status ?? 'active') === 'active',
          )
          .map((x) => ({ userId: x.userId, role: x.role })),
      ),
    },
    franchise: {
      findUnique: jest.fn(async () =>
        opts.franchise ? { status: opts.franchise.status } : null,
      ),
    },
    franchiseUser: {
      findFirst: jest.fn(async ({ where }) => {
        const m = opts.franchise?.users.find((u) => u.userId === where.userId);
        return m ? { role: m.role, permissions: [] } : null;
      }),
      findMany: jest.fn(async ({ where }) =>
        (opts.franchise?.users ?? [])
          .filter((u) => (where.userId.in as string[]).includes(u.userId))
          .map((u) => ({ userId: u.userId, role: u.role })),
      ),
    },
    devicePinUser: {
      findMany: jest.fn(async ({ where }) =>
        where.deviceId === DEV && where.businessId === BIZ
          ? pins.map((userId) => ({ userId }))
          : [],
      ),
      count: jest.fn(
        async ({ where }) => pins.filter((p) => p !== where.userId.not).length,
      ),
      upsert: jest.fn(async ({ create }) => {
        if (!pins.includes(create.userId)) pins.push(create.userId);
        return { ...create };
      }),
      deleteMany: jest.fn(async ({ where }) => {
        const before = pins.length;
        pins = pins.filter((p) => p !== where.userId);
        return { count: before - pins.length };
      }),
    },
    catalogHead: { findFirst: jest.fn(async () => ({ revision: 9 })) },
    offlineGrant: { create: jest.fn(async ({ data }) => data) },
    auditLog: { create: jest.fn(async () => ({})) },
  };
  prisma.$transaction = jest.fn(async (cb: (tx: unknown) => unknown) =>
    cb(prisma),
  );
  const keyring = opts.keyring ?? ring();
  const service = new OfflineGrantService(prisma, keyring);
  return { service, prisma, keyring };
}

const sharedDevice: RequestDevice = {
  id: DEV,
  businessId: BIZ,
  userId: null,
  kind: 'shared',
  mode: 'counter',
};

function sessionOf(
  userId: string,
  over: Record<string, unknown> = {},
): UserSession {
  return {
    user: { id: userId, email: `${userId}@example.in` },
    session: { id: `s-${userId}`, deviceId: DEV, ...over },
  };
}

async function decode(service: OfflineGrantService, token: string) {
  const r = await verifyOfflineGrant(token, service.publishedKeys().keys, {
    now: NOW.getTime() + 1000,
    deviceId: DEV,
    businessId: BIZ,
  });
  if (r.ok === false) {
    throw new Error(
      `grant did not verify: ${(r as { reason: string }).reason}`,
    );
  }
  return r.claims;
}

describe('OfflineGrantService.issue', () => {
  it('issues a signed grant for a shared counter: owner, manager and staff, each with role caps', async () => {
    const { service, prisma } = setup();
    const res = await service.issue(
      DEV,
      sharedDevice,
      sessionOf('u-staff'),
      NOW,
    );
    expect(res.staffCount).toBe(3);
    expect(res.kid).toBe('test-k1');
    expect(res.expiresAt).toBe('2026-10-18T10:00:00.000Z'); // 72 h default

    const c = await decode(service, res.grant);
    expect(c).toMatchObject({
      iss: 'luna',
      typ: 'offline-grant+v1',
      jti: res.grantId,
      sub: DEV,
      bid: BIZ,
      deviceCode: 'A1',
      tz: 'Asia/Kolkata',
      fyStart: 4,
      menuRevision: 9,
      taxVersion: 3,
      device: { mode: 'counter' },
      limits: {
        currency: 'INR',
        cashPerPeriod: 50_000,
        upiPerTxn: 10_000,
        discountPctMax: 20,
        approveMaxPct: 50,
        approveMaxPerOrder: 2_000,
        approvePerPeriod: 10_000,
      },
    });
    expect(c.exp - c.iat).toBe(72 * 3600);
    const byId = Object.fromEntries(c.staff.map((s) => [s.uid, s]));
    expect(byId['u-staff']).toEqual({
      uid: 'u-staff',
      name: 'Sam',
      role: 'staff',
      caps: {
        orders: true,
        voidAfterKot: false,
        discountPct: 20,
        discountMaxAmount: 0,
        tenders: ['cash', 'card_terminal', 'upi_unverified'],
        approveOffline: false,
        approveMaxPct: 0,
        approveMaxAmount: 0,
      },
    });
    expect(byId['u-mgr'].caps).toMatchObject({
      approveOffline: true,
      voidAfterKot: true,
      approveMaxPct: 50,
      approveMaxAmount: 2_000,
    });
    expect(byId['u-owner'].caps.approveOffline).toBe(true);

    // Display names only: no email, phone, PIN material or money totals.
    const text = JSON.stringify(c);
    expect(text).not.toMatch(/example\.in|\+91|pin|hash|total/i);

    // The exact signed claims are kept for replay checks, tenant-scoped.
    expect(prisma.offlineGrant.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: res.grantId,
        businessId: BIZ,
        deviceId: DEV,
        issuedTo: 'u-staff',
        kid: 'test-k1',
        claims: c,
      }),
    });
    // Every lookup is scoped to the device's own business.
    expect(prisma.device.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: DEV, businessId: BIZ, kind: 'shared' },
      }),
    );
    expect(prisma.devicePinUser.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deviceId: DEV, businessId: BIZ } }),
    );
  });

  it('lists only people with a device PIN here who are still active members with an offline role', async () => {
    const { service } = setup({
      members: [
        { userId: 'u-staff', role: 'staff', name: 'Sam' },
        { userId: 'u-acc', role: 'accountant', name: 'Asha' },
        { userId: 'u-gone', role: 'staff', status: 'inactive', name: 'Gone' },
        { userId: 'u-banned', role: 'manager', banned: true },
        { userId: 'u-nopin', role: 'manager', name: 'No Pin' },
        { userId: 'u-noname', role: 'staff', name: '  ' },
        { userId: 'u-mail', role: 'staff', name: 'priya@example.in' },
        { userId: 'u-phone', role: 'staff', name: '+91 98765 43210' },
      ],
      pins: [
        'u-staff',
        'u-acc',
        'u-gone',
        'u-banned',
        'u-noname',
        'u-mail',
        'u-phone',
        'u-stranger',
      ],
    });
    const res = await service.issue(
      DEV,
      sharedDevice,
      sessionOf('u-staff'),
      NOW,
    );
    const c = await decode(service, res.grant);
    expect(c.staff.map((s) => [s.uid, s.name])).toEqual([
      ['u-mail', 'Team member'],
      ['u-noname', 'Team member'],
      ['u-phone', 'Team member'],
      ['u-staff', 'Sam'],
    ]);
  });

  it('includes a franchise owner reaching the location through an active franchise', async () => {
    const { service } = setup({
      members: [{ userId: 'u-staff', role: 'staff', name: 'Sam' }],
      pins: ['u-staff', 'u-fo'],
      franchise: {
        id: 'fr-1',
        status: 'active',
        users: [{ userId: 'u-fo', role: 'franchise_owner', name: 'Farah' }],
      },
    });
    const c = await decode(
      service,
      (await service.issue(DEV, sharedDevice, sessionOf('u-staff'), NOW)).grant,
    );
    expect(c.staff.find((s) => s.uid === 'u-fo')?.role).toBe('franchise_owner');
  });

  it('gives a device its code on its first grant (letters only, never C/D), once', async () => {
    const { service, prisma } = setup({
      device: {
        id: DEV,
        mode: 'counter',
        seriesCode: null,
        revokedAt: null,
        wipeRequestedAt: null,
      },
    });
    prisma.device.findMany = jest.fn(async () => [
      { seriesCode: 'A ' },
      { seriesCode: 'B ' },
    ]);
    prisma.device.updateMany = jest.fn(async () => ({ count: 1 }));
    const res = await service.issue(
      DEV,
      sharedDevice,
      sessionOf('u-owner'),
      NOW,
    );
    expect((await decode(service, res.grant)).deviceCode).toBe('E');
    expect(prisma.device.findMany.mock.calls[0][0].where.businessId).toBe(BIZ);
    expect(prisma.device.updateMany).toHaveBeenCalledWith({
      where: { id: DEV, businessId: BIZ, seriesCode: null },
      data: { seriesCode: 'E' },
    });

    // A lost race on the unique key takes the next free code.
    const second = setup({
      device: {
        id: DEV,
        mode: 'counter',
        seriesCode: null,
        revokedAt: null,
        wipeRequestedAt: null,
      },
    });
    let taken = ['A'];
    second.prisma.device.findMany = jest.fn(async () =>
      taken.map((seriesCode) => ({ seriesCode })),
    );
    second.prisma.device.updateMany = jest
      .fn()
      .mockImplementationOnce(async () => {
        taken = ['A', 'B'];
        throw Object.assign(new Error('unique'), { code: 'P2002' });
      })
      .mockImplementationOnce(async () => ({ count: 1 }));
    const res2 = await second.service.issue(
      DEV,
      sharedDevice,
      sessionOf('u-owner'),
      NOW,
    );
    expect((await decode(second.service, res2.grant)).deviceCode).toBe('E');
  });

  it('CQ-3: carries the owner drawer opt-out in the limits', async () => {
    const { service } = setup({
      business: {
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        address: {},
        franchiseId: null,
        settings: { cashDrawerRequired: false },
      },
    });
    const res = await service.issue(DEV, sharedDevice, sessionOf('u-mgr'), NOW);
    const c = await decode(service, res.grant);
    expect(c.limits.cashDrawerRequired).toBe(false);
  });

  it('applies the owner offline settings: window and caps', async () => {
    const { service } = setup({
      business: {
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        address: {},
        franchiseId: null,
        settings: {
          offline: {
            windowHours: 24,
            cashPerPeriod: 20_000,
            tenders: ['cash'],
            upiPerTxn: 5_000,
            approveMaxPct: 30,
            approveMaxPerOrder: 1_000,
            approvePerPeriod: 4_000,
          },
        },
      },
    });
    const res = await service.issue(DEV, sharedDevice, sessionOf('u-mgr'), NOW);
    expect(res.expiresAt).toBe('2026-10-16T10:00:00.000Z');
    const c = await decode(service, res.grant);
    expect(c.limits).toEqual({
      currency: 'INR',
      cashPerPeriod: 20_000,
      upiPerTxn: 5_000,
      discountPctMax: 20,
      approveMaxPct: 30,
      approveMaxPerOrder: 1_000,
      approvePerPeriod: 4_000,
      // CQ-3: default required (the setting is unset).
      cashDrawerRequired: true,
    });
    const mgr = c.staff.find((s) => s.uid === 'u-mgr')!;
    expect(mgr.caps).toMatchObject({
      tenders: ['cash'],
      approveMaxPct: 30,
      approveMaxAmount: 1_000,
      discountPct: 30,
      discountMaxAmount: 1_000,
    });
    expect(c.staff.find((s) => s.uid === 'u-staff')!.caps.approveOffline).toBe(
      false,
    );
  });

  it('a non-INR business is off until the owner sets caps in its currency', async () => {
    const usd = (offline?: object) =>
      setup({
        business: {
          status: 'active',
          timezone: 'America/New_York',
          currency: 'USD',
          address: { country: 'US' },
          franchiseId: null,
          settings: offline ? { offline } : {},
        },
      }).service;
    await expect(
      usd().issue(DEV, sharedDevice, sessionOf('u-mgr'), NOW),
    ).rejects.toMatchObject({ response: { code: 'OFFLINE_GRANT_DISABLED' } });
    const service = usd({ enabled: true, cashPerPeriod: 600 });
    const c = await decode(
      service,
      (await service.issue(DEV, sharedDevice, sessionOf('u-mgr'), NOW)).grant,
    );
    expect(c.limits).toMatchObject({ currency: 'USD', cashPerPeriod: 600 });
    expect(c.fyStart).toBe(1);
    expect(c.staff[0].caps.tenders).toEqual(['cash', 'card_terminal']);
  });

  it('refuses a personal device that names no business (or is in a browser)', async () => {
    const { service, prisma } = setup();
    const personal: RequestDevice = {
      id: DEV,
      businessId: null,
      userId: 'u-owner',
      kind: 'personal',
      mode: null,
    };
    await expect(
      service.issue(DEV, personal, sessionOf('u-owner'), NOW),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_GRANT_DEVICE_INELIGIBLE' },
    });
    await expect(
      service.issue(DEV, personal, sessionOf('u-owner'), NOW, {
        client: 'android/1.0.0',
      }),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_GRANT_DEVICE_INELIGIBLE' },
    });
    expect(prisma.offlineGrant.create).not.toHaveBeenCalled();
  });

  it('refuses a revoked device', async () => {
    const { service, prisma } = setup({
      device: {
        id: DEV,
        mode: 'counter',
        seriesCode: null,
        revokedAt: new Date('2026-10-14T00:00:00Z'),
        wipeRequestedAt: new Date('2026-10-14T00:00:00Z'),
      },
    });
    await expect(
      service.issue(DEV, sharedDevice, sessionOf('u-mgr'), NOW),
    ).rejects.toMatchObject({
      status: 401,
      response: { code: 'DEVICE_REVOKED', details: { wipe: true } },
    });
    expect(prisma.offlineGrant.create).not.toHaveBeenCalled();
  });

  it('refuses a device of another business (or none) as not found', async () => {
    const { service } = setup({ device: null });
    await expect(
      service.issue(DEV, sharedDevice, sessionOf('u-mgr'), NOW),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_NOT_FOUND' } });
  });

  it('refuses a suspended or deleted business', async () => {
    for (const [status, code] of [
      ['suspended', 'BUSINESS_SUSPENDED'],
      ['deleted', 'BUSINESS_DELETED'],
    ]) {
      const { service } = setup({
        business: {
          status,
          settings: {},
          timezone: 'UTC',
          currency: 'INR',
          address: {},
        },
      });
      await expect(
        service.issue(DEV, sharedDevice, sessionOf('u-mgr'), NOW),
      ).rejects.toMatchObject({ response: { code } });
    }
  });

  it('refuses when the owner turned offline off', async () => {
    const { service } = setup({
      business: {
        status: 'active',
        settings: { offline: { enabled: false } },
        timezone: 'UTC',
        currency: 'INR',
        address: {},
        franchiseId: null,
      },
    });
    await expect(
      service.issue(DEV, sharedDevice, sessionOf('u-mgr'), NOW),
    ).rejects.toMatchObject({ response: { code: 'OFFLINE_GRANT_DISABLED' } });
  });

  it('refuses callers who may not work offline', async () => {
    const { service } = setup({
      members: [
        { userId: 'u-acc', role: 'accountant' },
        { userId: 'u-staff', role: 'staff' },
      ],
    });
    await expect(
      service.issue(DEV, sharedDevice, sessionOf('u-acc'), NOW),
    ).rejects.toMatchObject({ response: { code: 'OFFLINE_ROLE_INELIGIBLE' } });
    await expect(
      service.issue(DEV, sharedDevice, sessionOf('u-stranger'), NOW),
    ).rejects.toMatchObject({ response: { code: 'BUSINESS_ACCESS_DENIED' } });
    await expect(
      service.issue(
        DEV,
        sharedDevice,
        sessionOf('u-staff', { impersonatedBy: 'admin' }),
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'OFFLINE_ROLE_INELIGIBLE' } });
  });

  it('needs the device signature, for itself, with a session made on it', async () => {
    const { service } = setup();
    await expect(
      service.issue(DEV, null, sessionOf('u-staff'), NOW),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_SIGNATURE_INVALID' } });
    await expect(
      service.issue('other-device', sharedDevice, sessionOf('u-staff'), NOW),
    ).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
    await expect(
      service.issue(
        DEV,
        sharedDevice,
        sessionOf('u-staff', { deviceId: null }),
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_SIGN_IN_FORBIDDEN' } });
  });

  it('503s without a signing key', async () => {
    const { service } = setup({
      keyring: loadOfflineGrantKeyring(() => undefined, true),
    });
    await expect(
      service.issue(DEV, sharedDevice, sessionOf('u-staff'), NOW),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: 'OFFLINE_GRANT_UNAVAILABLE' },
    });
    expect(service.publishedKeys()).toEqual({ keys: [] });
  });

  it('publishes the active and retiring keys, and a tampered grant fails', async () => {
    const retiring = generateKeyPairSync('ed25519').publicKey;
    const { privateKey } = generateKeyPairSync('ed25519');
    const keyring = loadOfflineGrantKeyring(
      (n) =>
        n === OFFLINE_GRANT_SIGNING_KEY_ENV
          ? `new:${privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')}`
          : n === OFFLINE_GRANT_VERIFY_KEYS_ENV
            ? `old:${retiring.export({ type: 'spki', format: 'der' }).toString('base64')}`
            : undefined,
      true,
    );
    const { service } = setup({ keyring });
    expect(service.publishedKeys().keys.map((k) => [k.kid, k.active])).toEqual([
      ['new', true],
      ['old', false],
    ]);
    const { grant } = await service.issue(
      DEV,
      sharedDevice,
      sessionOf('u-staff'),
      NOW,
    );
    const [h, p, s] = grant.split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    claims.staff = claims.staff.map((x: { caps: object }) => ({
      ...x,
      caps: { ...x.caps, approveOffline: true },
    }));
    const forged = `${h}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${s}`;
    const r = await verifyOfflineGrant(forged, service.publishedKeys().keys, {
      now: NOW.getTime(),
    });
    expect(r).toEqual({ ok: false, reason: 'bad_signature' });
  });
});

describe('OfflineGrantService.issue on a personal device (OFF-04b)', () => {
  const personalOf = (userId: string): RequestDevice => ({
    id: DEV,
    businessId: null,
    userId,
    kind: 'personal',
    mode: null,
  });
  const app = { businessId: BIZ, client: 'android/0.4.0' };
  const personalRow = {
    id: DEV,
    revokedAt: null,
    wipeRequestedAt: null,
  };

  it('a MANAGER+ member’s own device in the app gets a grant listing only them, with role caps and no device code', async () => {
    for (const userId of ['u-owner', 'u-mgr']) {
      const { service, prisma } = setup({ device: personalRow });
      const res = await service.issue(
        DEV,
        personalOf(userId),
        sessionOf(userId),
        NOW,
        app,
      );
      expect(res.staffCount).toBe(1);
      const c = await decode(service, res.grant);
      expect(c.sub).toBe(DEV);
      expect(c.bid).toBe(BIZ);
      expect(c.deviceCode).toBeNull();
      expect(c.device).toEqual({ mode: 'counter' });
      expect(c.staff.map((s) => s.uid)).toEqual([userId]);
      expect(c.staff[0].caps).toMatchObject({
        orders: true,
        voidAfterKot: true,
        approveOffline: true,
      });
      // Same window and limits as a shared device (72 h default).
      expect(c.exp - c.iat).toBe(72 * 3600);
      expect(c.limits).toMatchObject({ cashPerPeriod: 50_000 });
      // The device row is looked up as this user's personal device.
      expect(prisma.device.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: DEV, kind: 'personal', userId },
        }),
      );
      expect(prisma.offlineGrant.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          id: res.grantId,
          businessId: BIZ,
          deviceId: DEV,
          issuedTo: userId,
        }),
      });
    }
  });

  it('a STAFF member’s own device gets nothing (read-only offline)', async () => {
    const { service, prisma } = setup({ device: personalRow });
    await expect(
      service.issue(DEV, personalOf('u-staff'), sessionOf('u-staff'), NOW, app),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_ROLE_INELIGIBLE' },
    });
    expect(prisma.offlineGrant.create).not.toHaveBeenCalled();
  });

  it('the browser / PWA gets nothing: no native app header, no grant', async () => {
    const { service, prisma } = setup({ device: personalRow });
    for (const client of [null, undefined, '', 'web/1.0', 'Mozilla/5.0']) {
      await expect(
        service.issue(DEV, personalOf('u-owner'), sessionOf('u-owner'), NOW, {
          businessId: BIZ,
          client,
        }),
      ).rejects.toMatchObject({
        response: { code: 'OFFLINE_GRANT_DEVICE_INELIGIBLE' },
      });
    }
    expect(prisma.offlineGrant.create).not.toHaveBeenCalled();
  });

  it('refuses someone else’s device, a session made elsewhere, a support session', async () => {
    const { service, prisma } = setup({ device: personalRow });
    // Signed by u-owner's device, but the session is u-mgr's.
    await expect(
      service.issue(DEV, personalOf('u-owner'), sessionOf('u-mgr'), NOW, app),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_GRANT_DEVICE_INELIGIBLE' },
    });
    await expect(
      service.issue(
        DEV,
        personalOf('u-owner'),
        sessionOf('u-owner', { deviceId: 'another-device' }),
        NOW,
        app,
      ),
    ).rejects.toMatchObject({
      response: { code: 'DEVICE_SIGN_IN_FORBIDDEN' },
    });
    await expect(
      service.issue(
        DEV,
        personalOf('u-owner'),
        sessionOf('u-owner', { impersonatedBy: 'admin' }),
        NOW,
        app,
      ),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_ROLE_INELIGIBLE' },
    });
    expect(prisma.offlineGrant.create).not.toHaveBeenCalled();
  });

  it('refuses a business the caller doesn’t belong to, one with offline off, a suspended one, a revoked device', async () => {
    await expect(
      setup({ device: personalRow }).service.issue(
        DEV,
        personalOf('u-owner'),
        sessionOf('u-owner'),
        NOW,
        { ...app, businessId: 'biz-other' },
      ),
    ).rejects.toMatchObject({
      response: { code: 'BUSINESS_ACCESS_DENIED' },
    });
    await expect(
      setup({
        device: personalRow,
        business: {
          status: 'active',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          settings: { offline: { enabled: false } },
          address: {},
        },
      }).service.issue(
        DEV,
        personalOf('u-owner'),
        sessionOf('u-owner'),
        NOW,
        app,
      ),
    ).rejects.toMatchObject({ response: { code: 'OFFLINE_GRANT_DISABLED' } });
    await expect(
      setup({
        device: personalRow,
        business: { status: 'suspended' },
      }).service.issue(
        DEV,
        personalOf('u-owner'),
        sessionOf('u-owner'),
        NOW,
        app,
      ),
    ).rejects.toMatchObject({ response: { code: 'BUSINESS_SUSPENDED' } });
    await expect(
      setup({
        device: { ...personalRow, revokedAt: new Date() },
      }).service.issue(
        DEV,
        personalOf('u-owner'),
        sessionOf('u-owner'),
        NOW,
        app,
      ),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_REVOKED' } });
    await expect(
      setup({ device: null }).service.issue(
        DEV,
        personalOf('u-owner'),
        sessionOf('u-owner'),
        NOW,
        app,
      ),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_NOT_FOUND' } });
  });

  it('a franchise owner without a member row here gets none (replay would reject every sale)', async () => {
    const { service, prisma } = setup({
      device: personalRow,
      members: [],
      franchise: {
        id: 'fr-1',
        status: 'active',
        users: [{ userId: 'u-fr', role: 'franchise_owner', name: 'Fran' }],
      },
    });
    await expect(
      service.issue(DEV, personalOf('u-fr'), sessionOf('u-fr'), NOW, app),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_ROLE_INELIGIBLE' },
    });
    expect(prisma.offlineGrant.create).not.toHaveBeenCalled();
  });

  it('a manager demoted to staff gets no fresh grant', async () => {
    const { service } = setup({
      device: personalRow,
      members: [{ userId: 'u-mgr', role: 'staff', name: 'Meera' }],
    });
    await expect(
      service.issue(DEV, personalOf('u-mgr'), sessionOf('u-mgr'), NOW, app),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_ROLE_INELIGIBLE' },
    });
  });
});

describe('OfflineGrantService device PINs', () => {
  it('records that a PIN exists (never the PIN) and audits it', async () => {
    const { service, prisma } = setup({ pins: [] });
    const res = await service.registerPin(
      DEV,
      sharedDevice,
      sessionOf('u-staff'),
      {},
      NOW,
    );
    expect(res).toEqual({
      deviceId: DEV,
      userId: 'u-staff',
      setAt: NOW.toISOString(),
    });
    const call = prisma.devicePinUser.upsert.mock.calls[0][0];
    expect(call.create).toEqual({
      deviceId: DEV,
      userId: 'u-staff',
      businessId: BIZ,
      setAt: NOW,
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: BIZ,
        userId: 'u-staff',
        action: 'device.pin_registered',
        resourceId: DEV,
        details: {},
      }),
    });
  });

  it('refuses personal devices, revoked devices, suspended businesses and accountants', async () => {
    const personal: RequestDevice = {
      ...sharedDevice,
      kind: 'personal',
      businessId: null,
    };
    await expect(
      setup().service.registerPin(DEV, personal, sessionOf('u-staff')),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_GRANT_DEVICE_INELIGIBLE' },
    });

    await expect(
      setup({
        device: { id: DEV, revokedAt: new Date(), wipeRequestedAt: null },
      }).service.registerPin(DEV, sharedDevice, sessionOf('u-staff')),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_REVOKED' } });

    await expect(
      setup({ business: { status: 'suspended' } }).service.registerPin(
        DEV,
        sharedDevice,
        sessionOf('u-staff'),
      ),
    ).rejects.toMatchObject({ response: { code: 'BUSINESS_SUSPENDED' } });

    await expect(
      setup({
        members: [{ userId: 'u-acc', role: 'accountant' }],
      }).service.registerPin(DEV, sharedDevice, sessionOf('u-acc')),
    ).rejects.toMatchObject({ response: { code: 'OFFLINE_ROLE_INELIGIBLE' } });
  });

  it('caps the people per device', async () => {
    const many = Array.from({ length: 50 }, (_, i) => `u-${i}`);
    const { service } = setup({
      members: [{ userId: 'u-staff', role: 'staff' }],
      pins: many,
    });
    await expect(
      service.registerPin(DEV, sharedDevice, sessionOf('u-staff')),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_PIN_USER_LIMIT' } });
  });

  it('removes the caller only, scoped to the device business', async () => {
    const { service, prisma } = setup();
    expect(
      await service.removePin(DEV, sharedDevice, sessionOf('u-staff')),
    ).toEqual({
      deviceId: DEV,
      removed: true,
    });
    expect(prisma.devicePinUser.deleteMany).toHaveBeenCalledWith({
      where: { deviceId: DEV, userId: 'u-staff', businessId: BIZ },
    });
    expect(
      await service.removePin(DEV, sharedDevice, sessionOf('u-staff')),
    ).toEqual({
      deviceId: DEV,
      removed: false,
    });
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    // The next grant no longer lists them.
    const c = await decode(
      service,
      (await service.issue(DEV, sharedDevice, sessionOf('u-mgr'), NOW)).grant,
    );
    expect(c.staff.map((s) => s.uid)).not.toContain('u-staff');
  });
});
