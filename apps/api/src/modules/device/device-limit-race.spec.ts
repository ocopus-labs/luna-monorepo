import { generateKeyPairSync, sign } from 'crypto';
import { devicePairingPayload } from '@ocopus/domain';
import { DeviceService, hashPairingCode } from './device.service';

/**
 * Pricing v3 §3.12: the device limit holds under concurrency. Two devices
 * claim two different pairing codes of a Free business (limit 1, none
 * paired) at the same moment. The world below behaves like Postgres where it
 * matters: `pg_advisory_xact_lock` is a real per-key mutex held until the
 * transaction ends, each transaction sees committed rows plus its own, and a
 * throw rolls its writes back. Every read yields to the event loop, so
 * without the lock the two claims interleave (the control case proves the
 * test can see the race).
 */

const BIZ = 'biz-race';
const NOW = new Date('2026-10-24T10:00:00.000Z');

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

function claim(code: string) {
  const k = keys();
  const ts = NOW.getTime();
  return {
    code,
    publicKey: k.spki,
    keyAlgorithm: 'ed25519' as const,
    platform: 'android' as const,
    timestamp: String(ts),
    signature: k.sign(
      devicePairingPayload({ code, timestamp: ts, publicKey: k.spki }),
    ),
  };
}

const tick = () => new Promise<void>((r) => setImmediate(r));

function world(opts: { honourLocks: boolean; maxDevices?: number }) {
  const committed: Array<{
    id: string;
    restaurantId: string;
    kind: string;
    revokedAt: null;
  }> = [];
  const codes = new Map(
    ['AAAABBBB', 'CCCCDDDD'].map((c, i) => [
      hashPairingCode(c),
      {
        id: `code-${i}`,
        restaurantId: BIZ,
        createdBy: 'mgr',
        mode: 'counter',
        name: null,
        usedAt: null as Date | null,
      },
    ]),
  );
  const locks = new Map<string, Promise<void>>();
  let n = 0;

  const prisma = {
    $transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      const mine: typeof committed = [];
      const consumed: string[] = [];
      const releases: Array<() => void> = [];
      const tx = {
        $executeRaw: async (strings: TemplateStringsArray, key: string) => {
          if (
            !opts.honourLocks ||
            !strings.join('').includes('pg_advisory_xact_lock')
          )
            return 1;
          while (locks.has(key)) await locks.get(key);
          let release!: () => void;
          locks.set(key, new Promise<void>((r) => (release = r)));
          releases.push(() => {
            locks.delete(key);
            release();
          });
          return 1;
        },
        devicePairingCode: {
          updateMany: async ({ where }: { where: { codeHash: string } }) => {
            await tick();
            const c = codes.get(where.codeHash);
            if (!c || c.usedAt) return { count: 0 };
            c.usedAt = NOW;
            consumed.push(where.codeHash);
            return { count: 1 };
          },
          findUnique: async ({ where }: { where: { codeHash: string } }) =>
            codes.get(where.codeHash) ?? null,
          update: async () => ({}),
        },
        restaurant: {
          findUnique: async () => ({
            id: BIZ,
            name: 'Cafe',
            slug: 'cafe',
            type: 'cafe',
            status: 'active',
          }),
        },
        device: {
          count: async ({ where }: { where: { restaurantId: string } }) => {
            await tick();
            return [...committed, ...mine].filter(
              (d) => d.restaurantId === where.restaurantId,
            ).length;
          },
          create: async ({ data }: { data: Record<string, unknown> }) => {
            await tick();
            const row = {
              id: `dev-${++n}`,
              restaurantId: BIZ,
              kind: 'shared',
              revokedAt: null,
              ...data,
            } as never;
            mine.push(row);
            return {
              ...(row as object),
              name: 'Counter',
              mode: 'counter',
              platform: 'android',
              createdAt: NOW,
            } as never;
          },
        },
        subscription: { findMany: async () => [] },
        subscriptionPlan: {
          findUnique: async () =>
            opts.maxDevices === undefined
              ? null
              : {
                  id: 'free',
                  slug: 'free',
                  displayName: 'Free',
                  maxTeamMembers: 2,
                  maxOrdersPerMonth: 300,
                  aiMessagesPerPeriod: 0,
                  aiTrialMessages: 0,
                  maxDevices: opts.maxDevices,
                },
          findFirst: async () => null,
        },
        businessFeatureGrant: { findMany: async () => [] },
        auditLog: { create: async () => ({}) },
      };
      try {
        const out = await cb(tx);
        committed.push(...mine);
        return out;
      } catch (e) {
        for (const h of consumed) codes.get(h)!.usedAt = null;
        throw e;
      } finally {
        releases.forEach((r) => r());
      }
    },
  };
  const service = new DeviceService(
    prisma as never,
    { emit: jest.fn() } as never,
  );
  // The response's DTO projection reads names; not what this test is about.
  jest
    .spyOn(service as never, 'present')
    .mockImplementation((async (rows: unknown[]) => rows) as never);
  return { service, committed, codes };
}

describe('device limit: two claims racing for the last place (pricing v3 §3.12)', () => {
  it('with the device lock: exactly one registers, the other gets DEVICE_LIMIT and keeps its code', async () => {
    const w = world({ honourLocks: true });
    const results = await Promise.allSettled([
      w.service.register(claim('AAAABBBB'), {}, NOW),
      w.service.register(claim('CCCCDDDD'), {}, NOW),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0].reason.getResponse()).toMatchObject({
      code: 'DEVICE_LIMIT',
      used: 1,
      limit: 1,
    });
    expect(w.committed).toHaveLength(1);
    // The refused claim rolled back: its code is still unused (retry after an upgrade).
    expect([...w.codes.values()].filter((c) => c.usedAt === null)).toHaveLength(
      1,
    );
  });

  it('control: if the lock did nothing, both would register (the test sees the race)', async () => {
    const w = world({ honourLocks: false });
    const results = await Promise.allSettled([
      w.service.register(claim('AAAABBBB'), {}, NOW),
      w.service.register(claim('CCCCDDDD'), {}, NOW),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(w.committed).toHaveLength(2);
  });

  it('Starter-sized plan (3): three of four concurrent claims register', async () => {
    const w = world({ honourLocks: true, maxDevices: 3 });
    // Two more codes for four claims.
    for (const c of ['EEEEFFFF', 'GGGGHHHH'])
      w.codes.set(hashPairingCode(c), {
        id: c,
        restaurantId: BIZ,
        createdBy: 'mgr',
        mode: 'counter',
        name: null,
        usedAt: null,
      });
    const results = await Promise.allSettled(
      ['AAAABBBB', 'CCCCDDDD', 'EEEEFFFF', 'GGGGHHHH'].map((c) =>
        w.service.register(claim(c), {}, NOW),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(w.committed).toHaveLength(3);
  });

  it('never revokes devices already over the limit: it only refuses new ones', async () => {
    const w = world({ honourLocks: true });
    w.committed.push(
      { id: 'old-1', restaurantId: BIZ, kind: 'shared', revokedAt: null },
      { id: 'old-2', restaurantId: BIZ, kind: 'shared', revokedAt: null },
    );
    const err = await w.service
      .register(claim('AAAABBBB'), {}, NOW)
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'DEVICE_LIMIT',
      used: 2,
      limit: 1,
    });
    expect(w.committed.map((d) => d.id)).toEqual(['old-1', 'old-2']);
  });
});
