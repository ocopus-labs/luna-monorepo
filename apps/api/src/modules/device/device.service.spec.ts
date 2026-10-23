import { generateKeyPairSync, sign } from 'crypto';
import { DEVICE_LIMITS, devicePairingPayload } from '@ocopus/domain';
import { DEVICE_REVOKED_EVENT } from 'src/lib/events';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import {
  DeviceService,
  generatePairingCode,
  hashPairingCode,
} from './device.service';

const BIZ = 'biz-1';
const NOW = new Date('2026-10-13T10:00:00.000Z');

function keys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey
    .export({ type: 'spki', format: 'der' })
    .toString('base64');
  return {
    spki,
    sign: (p: string) =>
      sign(null, Buffer.from(p), privateKey).toString('base64url'),
  };
}

function deviceRow(over: Record<string, unknown> = {}) {
  return {
    id: 'dev-1',
    restaurantId: BIZ,
    userId: null,
    kind: 'shared',
    mode: 'counter',
    name: 'Counter 1',
    platform: 'windows',
    publicKey: 'k',
    keyAlgorithm: 'ed25519',
    appVersion: null,
    seriesCode: null,
    isHub: false,
    lastSeenAt: null,
    registeredBy: 'mgr',
    revokedAt: null,
    revokedBy: null,
    wipeRequestedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function setup() {
  const prisma = {
    device: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
      create: jest.fn(async ({ data }) =>
        deviceRow({ id: 'dev-new', ...data }),
      ),
      update: jest.fn(async ({ data }) => deviceRow(data)),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    devicePairingCode: {
      count: jest.fn(async () => 0),
      create: jest.fn(async ({ data }) => ({ id: 'code-1', ...data })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    restaurant: { findUnique: jest.fn() },
    session: {
      deleteMany: jest.fn(async () => ({ count: 2 })),
      findMany: jest.fn(async () => []),
    },
    pushSubscription: { deleteMany: jest.fn(async () => ({ count: 1 })) },
    user: { findMany: jest.fn(async () => []) },
    auditLog: { create: jest.fn() },
    platformAuditLog: { create: jest.fn() },
    // Pricing v3 §3.12: the device lock and the plan read (no subscription
    // row = Free, 1 device; count 0 above, so pairing is allowed).
    $executeRaw: jest.fn(async () => 1),
    subscription: { findMany: jest.fn(async () => []) },
    subscriptionPlan: {
      findUnique: jest.fn(async () => null),
      findFirst: jest.fn(async () => null),
    },
    businessFeatureGrant: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(async (cb: (tx: unknown) => unknown) => cb(prisma)),
  };
  const events = { emit: jest.fn() };
  const service = new DeviceService(prisma as never, events as never);
  return { prisma, events, service };
}

describe('pairing codes', () => {
  it('generates 8 characters from the unambiguous alphabet', () => {
    for (let i = 0; i < 50; i++)
      expect(generatePairingCode()).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
  });

  it('stores only the hash, scoped to the business, and audits it', async () => {
    const { prisma, service } = setup();
    const out = await service.createPairingCode(BIZ, 'mgr', {
      mode: 'kitchen',
    });
    expect(out.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // The QR is a link to the web app's /pair page (App Links), first FRONTEND_URL.
    expect(out.qrValue).toBe(`${primaryFrontendUrl()}/pair/${out.code}`);
    const data = prisma.devicePairingCode.create.mock.calls[0][0].data;
    expect(data.codeHash).toBe(hashPairingCode(out.code.replace('-', '')));
    expect(JSON.stringify(data)).not.toContain(out.code.replace('-', ''));
    expect(data).toMatchObject({
      restaurantId: BIZ,
      createdBy: 'mgr',
      mode: 'kitchen',
    });
    expect(new Date(out.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(
      DEVICE_LIMITS.pairingCodeTtlMinutes * 60_000,
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          restaurantId: BIZ,
          action: 'device.pairing_code_created',
        }),
      }),
    );
  });

  it('refuses a sixth waiting code with 429 PAIRING_CODE_LIMIT', async () => {
    const { prisma, service } = setup();
    prisma.devicePairingCode.count.mockResolvedValue(
      DEVICE_LIMITS.maxActivePairingCodes,
    );
    await expect(
      service.createPairingCode(BIZ, 'mgr', { mode: 'counter' }),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: 'PAIRING_CODE_LIMIT' },
    });
    expect(prisma.devicePairingCode.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ restaurantId: BIZ, usedAt: null }),
    });
  });

  it('pricing v3 §3.12: a Free business with its 1 device gets DEVICE_LIMIT, under the device lock', async () => {
    const { prisma, service } = setup();
    prisma.device.count.mockResolvedValue(1);
    await expect(
      service.createPairingCode(BIZ, 'mgr', { mode: 'counter' }),
    ).rejects.toMatchObject({
      response: { code: 'DEVICE_LIMIT', used: 1, limit: 1 },
    });
    expect(prisma.devicePairingCode.create).not.toHaveBeenCalled();
    const lock = prisma.$executeRaw.mock.calls[0] as unknown as [
      string[],
      string,
    ];
    expect(lock[1]).toBe(`devices:${BIZ}`);
  });

  it('refuses a code when the business is at the device cap', async () => {
    const { prisma, service } = setup();
    prisma.device.count.mockResolvedValue(
      DEVICE_LIMITS.maxSharedDevicesPerBusiness,
    );
    await expect(
      service.createPairingCode(BIZ, 'mgr', { mode: 'counter' }),
    ).rejects.toMatchObject({
      response: { code: 'DEVICE_LIMIT_REACHED' },
    });
  });
});

describe('register', () => {
  function body(code: string, k = keys(), ts = NOW.getTime()) {
    return {
      code,
      publicKey: k.spki,
      keyAlgorithm: 'ed25519' as const,
      platform: 'android' as const,
      timestamp: String(ts),
      signature: k.sign(
        devicePairingPayload({
          code: code.replace('-', '').toUpperCase(),
          timestamp: ts,
          publicKey: k.spki,
        }),
      ),
    };
  }

  function withCode(prisma: ReturnType<typeof setup>['prisma']) {
    prisma.devicePairingCode.findUnique.mockResolvedValue({
      id: 'code-1',
      restaurantId: BIZ,
      createdBy: 'mgr',
      mode: 'captain',
      name: null,
    });
    prisma.restaurant.findUnique.mockResolvedValue({
      id: BIZ,
      name: 'Cafe',
      slug: 'cafe',
      type: 'cafe',
      status: 'active',
    });
  }

  it('consumes the code atomically and registers a shared device in its mode', async () => {
    const { prisma, service } = setup();
    withCode(prisma);
    const out = await service.register(body('abcd-efgh'), {}, NOW);
    expect(prisma.devicePairingCode.updateMany).toHaveBeenCalledWith({
      where: {
        codeHash: hashPairingCode('ABCDEFGH'),
        usedAt: null,
        expiresAt: { gt: NOW },
      },
      data: { usedAt: NOW },
    });
    expect(prisma.device.create.mock.calls[0][0].data).toMatchObject({
      kind: 'shared',
      restaurantId: BIZ,
      mode: 'captain',
      name: 'Waiter phone',
      registeredBy: 'mgr',
    });
    expect(out.business).toEqual({
      id: BIZ,
      name: 'Cafe',
      slug: 'cafe',
      type: 'cafe',
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'device.paired',
          userId: 'mgr',
          restaurantId: BIZ,
        }),
      }),
    );
  });

  it('gives one answer for a used, expired or unknown code', async () => {
    const { prisma, service } = setup();
    prisma.devicePairingCode.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.register(body('ABCD-EFGH'), {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'PAIRING_CODE_INVALID' },
    });
    expect(prisma.device.create).not.toHaveBeenCalled();
  });

  it('refuses a malformed code before touching the database', async () => {
    const { prisma, service } = setup();
    await expect(
      service.register(body('0000-0000'), {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'PAIRING_CODE_INVALID' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('requires a signature by the key being registered, and a fresh one', async () => {
    const { prisma, service } = setup();
    const b = body('ABCD-EFGH');
    await expect(
      service.register({ ...b, signature: keys().sign('x') }, {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'DEVICE_SIGNATURE_INVALID' },
    });
    const stale = body('ABCD-EFGH', keys(), NOW.getTime() - 10 * 60_000);
    await expect(service.register(stale, {}, NOW)).rejects.toMatchObject({
      response: { code: 'DEVICE_SIGNATURE_INVALID' },
    });
    await expect(
      service.register(
        { ...b, publicKey: 'bm90IGEga2V5IG5vdCBhIGtleSBub3QgYSBrZXkgbm90' },
        {},
        NOW,
      ),
    ).rejects.toMatchObject({
      response: { code: 'DEVICE_KEY_INVALID' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a suspended business', async () => {
    const { prisma, service } = setup();
    withCode(prisma);
    prisma.restaurant.findUnique.mockResolvedValue({
      id: BIZ,
      name: 'x',
      slug: 'x',
      type: 'cafe',
      status: 'suspended',
    });
    await expect(
      service.register(body('ABCD-EFGH'), {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'PAIRING_CODE_INVALID' },
    });
    expect(prisma.device.create).not.toHaveBeenCalled();
  });
});

describe('management is tenant scoped', () => {
  it('lists only this business’s shared devices', async () => {
    const { prisma, service } = setup();
    await service.list(BIZ, NOW);
    expect(prisma.device.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ restaurantId: BIZ, kind: 'shared' }),
      }),
    );
  });

  it('renames within the business and audits before/after', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValue(deviceRow());
    await service.update(BIZ, 'dev-1', 'mgr', { name: 'Front counter' });
    expect(prisma.device.findFirst).toHaveBeenCalledWith({
      where: { id: 'dev-1', restaurantId: BIZ, kind: 'shared' },
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      restaurantId: BIZ,
      action: 'device.renamed',
      resourceId: 'dev-1',
      details: {
        before: { name: 'Counter 1' },
        after: { name: 'Front counter' },
      },
    });
  });

  it('404s a device of another business', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValue(null);
    await expect(
      service.update('other-biz', 'dev-1', 'mgr', { name: 'x' }),
    ).rejects.toMatchObject({
      response: { code: 'DEVICE_NOT_FOUND' },
    });
    await expect(
      service.revoke('other-biz', 'dev-1', 'mgr', false),
    ).rejects.toMatchObject({
      response: { code: 'DEVICE_NOT_FOUND' },
    });
    expect(prisma.session.deleteMany).not.toHaveBeenCalled();
  });
});

describe('revoke', () => {
  it('marks it revoked, ends its sessions in the same transaction, audits, then drops sockets', async () => {
    const { prisma, events, service } = setup();
    prisma.device.findFirst.mockResolvedValue(deviceRow());
    const out = await service.revoke(BIZ, 'dev-1', 'mgr', true, {}, NOW);
    expect(prisma.device.update).toHaveBeenCalledWith({
      where: { id: 'dev-1' },
      data: { revokedAt: NOW, revokedBy: 'mgr', wipeRequestedAt: NOW },
    });
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({
      where: { deviceId: 'dev-1' },
    });
    // NAT-02 review M3: its push subscriptions go in the same transaction.
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { deviceId: 'dev-1' },
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      restaurantId: BIZ,
      action: 'device.revoked',
      details: { wipe: true, sessionsEnded: 2 },
    });
    expect(events.emit).toHaveBeenCalledWith(
      DEVICE_REVOKED_EVENT,
      expect.objectContaining({ deviceId: 'dev-1', businessId: BIZ }),
    );
    expect(out.wipeRequested).toBe(true);
    expect(out.activeSessions).toBe(0);
  });

  it('is idempotent on a revoked device but still ends stray sessions', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValue(
      deviceRow({ revokedAt: NOW, revokedBy: 'mgr' }),
    );
    prisma.session.deleteMany.mockResolvedValue({ count: 0 });
    await service.revoke(BIZ, 'dev-1', 'mgr', false, {}, NOW);
    expect(prisma.device.update).not.toHaveBeenCalled();
    expect(prisma.session.deleteMany).toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe('personal devices', () => {
  it('lists and revokes only the caller’s own devices', async () => {
    const { prisma, service } = setup();
    await service.listPersonal('u1', NOW);
    expect(prisma.device.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', kind: 'personal' }),
      }),
    );
    prisma.device.findFirst.mockResolvedValue(
      deviceRow({
        kind: 'personal',
        restaurantId: null,
        userId: 'u1',
        mode: null,
      }),
    );
    await service.revokePersonal('u1', 'dev-1', {}, NOW);
    expect(prisma.device.findFirst).toHaveBeenCalledWith({
      where: { id: 'dev-1', userId: 'u1', kind: 'personal' },
    });
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({
      where: { deviceId: 'dev-1' },
    });
    expect(prisma.platformAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'device.revoked',
          targetType: 'device',
        }),
      }),
    );
  });
});

describe('a shared device setting its own mode (NAT-04)', () => {
  const self = {
    id: 'dev-1',
    restaurantId: BIZ,
    userId: null,
    kind: 'shared' as const,
    mode: 'counter',
  };

  it('changes only its own row in its own business, and audits it as the device', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValue(deviceRow());
    const out = await service.setOwnMode(self, 'captain', {}, NOW);
    expect(prisma.device.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'dev-1',
        restaurantId: BIZ,
        kind: 'shared',
        revokedAt: null,
      },
    });
    expect(prisma.device.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'dev-1',
        restaurantId: BIZ,
        kind: 'shared',
        revokedAt: null,
      },
      data: { mode: 'captain', lastSeenAt: NOW },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        restaurantId: BIZ,
        userId: null,
        action: 'device.mode_changed',
        resourceId: 'dev-1',
        details: {
          by: 'device',
          before: { mode: 'counter' },
          after: { mode: 'captain' },
        },
      }),
    });
    expect(out).toEqual(
      expect.objectContaining({
        id: 'dev-1',
        mode: 'captain',
        businessId: BIZ,
      }),
    );
  });

  it('does not audit a no-op', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValue(deviceRow());
    await service.setOwnMode(self, 'counter', {}, NOW);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('404s a personal device and a row it cannot see (revoked, moved)', async () => {
    const { prisma, service } = setup();
    await expect(
      service.setOwnMode(
        { ...self, kind: 'personal', restaurantId: null, userId: 'u1' },
        'captain',
        {},
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_NOT_FOUND' } });
    expect(prisma.device.findFirst).not.toHaveBeenCalled();
    prisma.device.findFirst.mockResolvedValue(null);
    await expect(
      service.setOwnMode(self, 'captain', {}, NOW),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_NOT_FOUND' } });
    expect(prisma.device.update).not.toHaveBeenCalled();
    expect(prisma.device.updateMany).not.toHaveBeenCalled();
  });

  it('loses to a revoke that lands between the read and the write', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValue(deviceRow());
    prisma.device.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.setOwnMode(self, 'captain', {}, NOW),
    ).rejects.toMatchObject({ response: { code: 'DEVICE_NOT_FOUND' } });
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe('heartbeat (OFF-06: unsent outbox count)', () => {
  it('stores the outbox count with its time; a heartbeat without it leaves it alone', async () => {
    const { prisma, service } = setup();
    const now = new Date('2026-10-16T04:30:00Z');
    const device = {
      id: 'dev-1',
      restaurantId: 'r-1',
      kind: 'shared',
    } as never;
    await service.heartbeat(device, '1.4.0', 3, now);
    expect(prisma.device.update).toHaveBeenLastCalledWith({
      where: { id: 'dev-1' },
      data: {
        lastSeenAt: now,
        appVersion: '1.4.0',
        outboxPending: 3,
        outboxPendingAt: now,
      },
    });
    await service.heartbeat(device, undefined, undefined, now);
    expect(prisma.device.update).toHaveBeenLastCalledWith({
      where: { id: 'dev-1' },
      data: { lastSeenAt: now },
    });
  });
});
