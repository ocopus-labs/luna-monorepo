import {
  DeviceRecordCache,
  affectedDeviceId,
  createDeviceCacheInvalidationExtension,
} from './device-record-cache';
import type { DeviceAuthRecord } from './device-auth';

const rec = (id: string, extra: Partial<DeviceAuthRecord> = {}) =>
  ({
    id,
    restaurantId: 'r-1',
    userId: null,
    kind: 'shared',
    mode: 'counter',
    publicKey: 'k',
    keyAlgorithm: 'ed25519',
    revokedAt: null,
    wipeRequestedAt: null,
    ...extra,
  }) as DeviceAuthRecord;

describe('DeviceRecordCache (perf PR 2)', () => {
  it('serves a found device for its TTL, then reads again', async () => {
    let now = 0;
    const cache = new DeviceRecordCache(30_000, 100, () => now);
    const load = jest.fn(async () => rec('d-1'));
    await cache.remember('d-1', load);
    await cache.remember('d-1', load);
    expect(load).toHaveBeenCalledTimes(1);
    now = 30_000;
    await cache.remember('d-1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('never caches a missing device (a fresh pairing works at once)', async () => {
    const cache = new DeviceRecordCache();
    const load = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(rec('d-1'));
    await expect(cache.remember('d-1', load)).resolves.toBeNull();
    await expect(cache.remember('d-1', load)).resolves.toMatchObject({
      id: 'd-1',
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a lookup that started before a revoke is not kept', async () => {
    const cache = new DeviceRecordCache();
    let release!: (r: DeviceAuthRecord) => void;
    const slow = cache.remember(
      'd-1',
      () => new Promise<DeviceAuthRecord>((r) => (release = r)),
    );
    cache.invalidate('d-1');
    release(rec('d-1'));
    await slow;
    expect(cache.get('d-1')).toBeNull();
  });

  it('hits are copies', async () => {
    const cache = new DeviceRecordCache();
    await cache.remember('d-1', async () => rec('d-1'));
    const a = cache.get('d-1')!;
    a.revokedAt = new Date();
    expect(cache.get('d-1')!.revokedAt).toBeNull();
  });

  it('TTL 0 turns it off', async () => {
    const cache = new DeviceRecordCache(0);
    const load = jest.fn(async () => rec('d-1'));
    await cache.remember('d-1', load);
    await cache.remember('d-1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('device cache invalidation extension (perf PR 2)', () => {
  const run = async (
    cache: DeviceRecordCache,
    operation: string,
    args: unknown,
    query: (a: unknown) => Promise<unknown> = async () => ({}),
  ) => {
    // defineExtension may hand back a function of the client; unwrap it.
    const raw: any = createDeviceCacheInvalidationExtension(cache, 0);
    const ext =
      typeof raw === 'function' ? raw({ $extends: (d: any) => d }) : raw;
    return ext.query.device.$allOperations({ operation, args, query });
  };
  const seeded = async () => {
    const cache = new DeviceRecordCache();
    await cache.remember('d-1', async () => rec('d-1'));
    await cache.remember('d-2', async () => rec('d-2'));
    return cache;
  };

  it('a revoke (update by id) drops that device only', async () => {
    const cache = await seeded();
    const onInvalidate = jest.fn();
    cache.onInvalidate = onInvalidate;
    await run(cache, 'update', {
      where: { id: 'd-1' },
      data: { revokedAt: new Date() },
    });
    expect(cache.get('d-1')).toBeNull();
    expect(cache.get('d-2')).not.toBeNull();
    expect(onInvalidate).toHaveBeenCalledWith('d-1');
  });

  it('a write it can’t pin to one id drops everything', async () => {
    const cache = await seeded();
    await run(cache, 'updateMany', { where: { userId: 'u-1' }, data: {} });
    expect(cache.get('d-1')).toBeNull();
    expect(cache.get('d-2')).toBeNull();
  });

  it('a failed write drops everything; reads and creates drop nothing', async () => {
    const cache = await seeded();
    await run(cache, 'findUnique', { where: { id: 'd-1' } });
    await run(cache, 'create', { data: { id: 'd-9' } });
    expect(cache.get('d-1')).not.toBeNull();
    await expect(
      run(cache, 'update', { where: { id: 'd-1' } }, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(cache.get('d-2')).toBeNull();
  });

  it('affectedDeviceId reads where.id only', () => {
    expect(affectedDeviceId({ where: { id: 'd-1', restaurantId: 'r' } })).toBe(
      'd-1',
    );
    expect(affectedDeviceId({ where: { restaurantId: 'r' } })).toBeNull();
    expect(affectedDeviceId(null)).toBeNull();
  });
});
