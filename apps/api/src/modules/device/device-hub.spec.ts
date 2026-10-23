import { Prisma } from '@prisma/client';
import { DeviceService } from './device.service';

/**
 * LAN-01 (offline-write-brief §10.1, §10.3, BE-LAN-01): hub designation and
 * the outlet trust list (`GET …/devices/keys`).
 */

const BIZ = 'biz-1';
const OTHER = 'biz-2';
const NOW = new Date('2026-11-23T10:00:00.000Z');

function deviceRow(over: Record<string, unknown> = {}) {
  return {
    id: 'dev-1',
    restaurantId: BIZ,
    userId: null,
    kind: 'shared',
    mode: 'counter',
    name: 'Counter 1',
    platform: 'windows',
    publicKey: 'pk-1',
    keyAlgorithm: 'p256',
    appVersion: null,
    seriesCode: null,
    isHub: false,
    hubDesignatedAt: null,
    hubDesignatedBy: null,
    hubStatus: null,
    hubStatusAt: null,
    lastSeenAt: null,
    outboxPending: null,
    outboxPendingAt: null,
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
      findMany: jest.fn(async (): Promise<unknown[]> => []),
      update: jest.fn(async ({ data }) => deviceRow(data)),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    session: {
      deleteMany: jest.fn(async () => ({ count: 0 })),
      findMany: jest.fn(async () => []),
    },
    pushSubscription: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    user: { findMany: jest.fn(async () => []) },
    auditLog: { create: jest.fn() },
    $transaction: jest.fn(async (cb: (tx: unknown) => unknown) => cb(prisma)),
  };
  const service = new DeviceService(
    prisma as never,
    { emit: jest.fn() } as never,
  );
  return { prisma, service };
}

describe('devices/keys (the outlet trust list)', () => {
  it('lists only this business’s shared devices, with keys, hub and revoked flags', async () => {
    const { prisma, service } = setup();
    prisma.device.findMany.mockResolvedValueOnce([
      deviceRow({ id: 'hub', isHub: true, publicKey: 'pk-hub' }),
      deviceRow({ id: 'till', mode: 'counter', publicKey: 'pk-till' }),
      deviceRow({
        id: 'gone',
        isHub: true,
        revokedAt: new Date('2026-11-20T00:00:00Z'),
      }),
    ]);
    const out = await service.keys(BIZ, NOW, { hubAllowed: true });
    const where = prisma.device.findMany.mock.calls[0][0].where;
    // Tenant-scoped and shared-only: personal phones never join the hub.
    expect(where).toMatchObject({ restaurantId: BIZ, kind: 'shared' });
    // The select carries public keys only (no sessions, no secrets).
    expect(
      Object.keys(prisma.device.findMany.mock.calls[0][0].select).sort(),
    ).toEqual(
      [
        'id',
        'isHub',
        'keyAlgorithm',
        'mode',
        'name',
        'platform',
        'publicKey',
        'revokedAt',
      ].sort(),
    );
    expect(out.hubDeviceId).toBe('hub');
    expect(out.devices).toEqual([
      expect.objectContaining({
        id: 'hub',
        isHub: true,
        revoked: false,
        publicKey: 'pk-hub',
      }),
      expect.objectContaining({ id: 'till', isHub: false, revoked: false }),
      // A revoked device is never the hub, even with a stale flag.
      expect.objectContaining({ id: 'gone', isHub: false, revoked: true }),
    ]);
    expect(out.fetchedAt).toBe(NOW.toISOString());
  });

  it('keeps recently removed devices listed so the hub refuses them by name', async () => {
    const { prisma, service } = setup();
    await service.keys(BIZ, NOW, { hubAllowed: true });
    const where = prisma.device.findMany.mock.calls[0][0].where;
    expect(where.OR[0]).toEqual({ revokedAt: null });
    expect(where.OR[1].revokedAt.gte.getTime()).toBe(
      NOW.getTime() - 30 * 24 * 60 * 60_000,
    );
  });

  it('pricing v3 §3.8: without lan-hub no device is listed as the hub (keys stay)', async () => {
    const { prisma, service } = setup();
    prisma.device.findMany.mockResolvedValueOnce([
      deviceRow({ id: 'hub', isHub: true, publicKey: 'pk-hub' }),
      deviceRow({ id: 'till', mode: 'counter', publicKey: 'pk-till' }),
    ]);
    const out = await service.keys(BIZ, NOW, { hubAllowed: false });
    expect(out.hubDeviceId).toBeNull();
    expect(out.devices.map((d) => [d.id, d.isHub, d.publicKey])).toEqual([
      ['hub', false, 'pk-hub'],
      ['till', false, 'pk-till'],
    ]);
  });

  it('answers no hub when none is designated', async () => {
    const { service } = setup();
    const out = await service.keys(BIZ, NOW, { hubAllowed: true });
    expect(out).toEqual({
      devices: [],
      hubDeviceId: null,
      fetchedAt: NOW.toISOString(),
    });
  });
});

describe('hub designation', () => {
  it('designates an active shared Windows device, scoped and audited', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst
      .mockResolvedValueOnce(deviceRow({ id: 'pc' })) // target
      .mockResolvedValueOnce(null); // no previous hub
    const out = await service.designateHub(BIZ, 'pc', 'mgr', {}, NOW);
    expect(prisma.device.findFirst.mock.calls[0][0].where).toEqual({
      id: 'pc',
      restaurantId: BIZ,
      kind: 'shared',
    });
    const write = prisma.device.updateMany.mock.calls[0][0];
    expect(write.where).toMatchObject({
      id: 'pc',
      restaurantId: BIZ,
      revokedAt: null,
    });
    expect(write.data).toMatchObject({
      isHub: true,
      hubDesignatedAt: NOW,
      hubDesignatedBy: 'mgr',
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        restaurantId: BIZ,
        userId: 'mgr',
        action: 'device.hub_designated',
        resourceId: 'pc',
        details: expect.objectContaining({ previousHubId: null }),
      }),
    });
    expect(out.isHub).toBe(true);
  });

  it('moves the role: the previous hub is cleared in the same transaction', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst
      .mockResolvedValueOnce(deviceRow({ id: 'pc2' }))
      .mockResolvedValueOnce({ id: 'pc1' });
    await service.designateHub(BIZ, 'pc2', 'mgr', {}, NOW);
    const previousQuery = prisma.device.findFirst.mock.calls[1][0].where;
    expect(previousQuery).toMatchObject({ restaurantId: BIZ, isHub: true });
    const [clear, set] = prisma.device.updateMany.mock.calls.map((c) => c[0]);
    expect(clear.where).toEqual({ id: 'pc1', restaurantId: BIZ });
    expect(clear.data).toMatchObject({
      isHub: false,
      hubStatus: Prisma.DbNull,
    });
    expect(set.data.isHub).toBe(true);
    expect(
      prisma.auditLog.create.mock.calls[0][0].data.details.previousHubId,
    ).toBe('pc1');
  });

  it('is idempotent on the current hub (no write, no audit)', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValueOnce(
      deviceRow({ id: 'pc', isHub: true }),
    );
    const out = await service.designateHub(BIZ, 'pc', 'mgr', {}, NOW);
    expect(out.isHub).toBe(true);
    expect(prisma.device.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an Android tablet', { platform: 'android' }],
    ['a removed device', { revokedAt: NOW }],
  ])('refuses %s with HUB_DEVICE_INELIGIBLE', async (_label, over) => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValueOnce(deviceRow(over));
    await expect(
      service.designateHub(BIZ, 'dev-1', 'mgr', {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'HUB_DEVICE_INELIGIBLE' },
    });
    expect(prisma.device.updateMany).not.toHaveBeenCalled();
  });

  it('refuses another business’s device as not found (no cross-tenant hint)', async () => {
    const { prisma, service } = setup();
    // The lookup is scoped by restaurantId, so another business's id is simply absent.
    prisma.device.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.designateHub(OTHER, 'dev-1', 'mgr', {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'DEVICE_NOT_FOUND' },
    });
    expect(prisma.device.findFirst.mock.calls[0][0].where.restaurantId).toBe(
      OTHER,
    );
  });

  it('maps a concurrent designation (partial unique index) to HUB_DESIGNATION_CONFLICT', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst
      .mockResolvedValueOnce(deviceRow({ id: 'pc' }))
      .mockResolvedValueOnce(null);
    prisma.device.updateMany.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'x',
      }),
    );
    await expect(
      service.designateHub(BIZ, 'pc', 'mgr', {}, NOW),
    ).rejects.toMatchObject({
      response: { code: 'HUB_DESIGNATION_CONFLICT' },
    });
  });

  it('clears the hub (revocable), scoped and audited; idempotent otherwise', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValueOnce(
      deviceRow({ id: 'pc', isHub: true }),
    );
    const out = await service.clearHub(BIZ, 'pc', 'mgr');
    expect(out.isHub).toBe(false);
    expect(prisma.device.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'pc', restaurantId: BIZ },
      data: { isHub: false },
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data.action).toBe(
      'device.hub_cleared',
    );

    prisma.device.findFirst.mockResolvedValueOnce(deviceRow({ id: 'pc' }));
    await service.clearHub(BIZ, 'pc', 'mgr');
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('a revoke clears the hub flag in the same write', async () => {
    const { prisma, service } = setup();
    prisma.device.findFirst.mockResolvedValueOnce(
      deviceRow({ id: 'pc', isHub: true }),
    );
    await service.revoke(BIZ, 'pc', 'mgr', false, {}, NOW);
    const data = prisma.device.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ revokedAt: NOW, isHub: false });
    expect(prisma.auditLog.create.mock.calls[0][0].data.details.wasHub).toBe(
      true,
    );
  });

  it('keeps the hub’s heartbeat status only for the live hub’s own row', async () => {
    const { prisma, service } = setup();
    prisma.device.update.mockResolvedValueOnce(
      deviceRow({ id: 'pc', isHub: true }),
    );
    await service.heartbeat(
      { id: 'pc', kind: 'shared', restaurantId: BIZ } as never,
      undefined,
      undefined,
      NOW,
      {
        running: true,
        clients: 3,
        replicaAt: NOW.toISOString(),
        mdns: true,
        relayed: 12,
      },
    );
    expect(prisma.device.updateMany.mock.calls[0][0]).toEqual({
      where: {
        id: 'pc',
        restaurantId: BIZ,
        kind: 'shared',
        isHub: true,
        revokedAt: null,
      },
      data: {
        hubStatus: {
          running: true,
          clients: 3,
          replicaAt: NOW.toISOString(),
          mdns: true,
          relayed: 12,
        },
        hubStatusAt: NOW,
      },
    });
  });

  it('shows the hub flag and its last report in the device list', async () => {
    const { prisma, service } = setup();
    prisma.device.findMany.mockResolvedValueOnce([
      deviceRow({
        id: 'pc',
        isHub: true,
        hubStatus: {
          running: true,
          clients: 2,
          replicaAt: null,
          mdns: true,
          relayed: 4,
        },
        hubStatusAt: NOW,
      }),
      deviceRow({ id: 'till' }),
    ]);
    const out = await service.list(BIZ, NOW);
    expect(out.devices[0]).toMatchObject({
      isHub: true,
      hubStatus: {
        running: true,
        clients: 2,
        mdns: true,
        relayed: 4,
        reportedAt: NOW.toISOString(),
      },
    });
    expect(out.devices[1]).toMatchObject({ isHub: false, hubStatus: null });
  });
});
