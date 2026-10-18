import { SessionCache } from 'src/lib/auth/session-cache';
import { DeviceRecordCache } from 'src/lib/auth/device-record-cache';
import {
  PubSubClient,
  SESSION_CACHE_CHANNEL,
  SessionCacheSyncService,
} from './session-cache-sync.service';

/** Two in-memory "Redis" clients sharing one bus. */
function bus() {
  const subscribers: ((c: string, m: string) => void)[] = [];
  const make = (): PubSubClient & { published: string[] } => {
    const handlers: ((c: string, m: string) => void)[] = [];
    const client = {
      published: [] as string[],
      publish: jest.fn(async (channel: string, message: string) => {
        client.published.push(message);
        for (const s of subscribers) s(channel, message);
        return 1;
      }),
      subscribe: jest.fn(async () => {
        subscribers.push((c, m) => handlers.forEach((h) => h(c, m)));
        return 1;
      }),
      on: jest.fn((event: string, fn: any) => {
        if (event === 'message') handlers.push(fn);
        return client;
      }),
      quit: jest.fn(async () => 'OK'),
    };
    return client;
  };
  return make;
}

function session(userId: string) {
  return {
    session: { userId, expiresAt: new Date(Date.now() + 60_000) },
    user: { id: userId },
  };
}

async function instance(make: () => PubSubClient) {
  const svc = new SessionCacheSyncService();
  svc.cache = new SessionCache(15_000);
  svc.devices = new DeviceRecordCache(30_000);
  svc.createClient = make;
  await svc.onModuleInit();
  return svc;
}

describe('SessionCacheSyncService', () => {
  it('applies one instance’s invalidation on the others, not on itself twice', async () => {
    const make = bus();
    const a = await instance(make);
    const b = await instance(make);
    b.cache.set('k1', session('u1'), b.cache.currentEpoch());
    b.cache.set('k2', session('u2'), b.cache.currentEpoch());
    const aInvalidate = jest.spyOn(a.cache, 'invalidate');

    a.cache.invalidate('u1');
    await new Promise((r) => setImmediate(r));

    expect(b.cache.get('k1')).toBeNull();
    expect(b.cache.get('k2')).not.toBeNull();
    // a's own message is ignored (only the original local call).
    expect(aInvalidate).toHaveBeenCalledTimes(1);

    a.cache.invalidate(null);
    await new Promise((r) => setImmediate(r));
    expect(b.cache.get('k2')).toBeNull();

    await a.onModuleDestroy();
    await b.onModuleDestroy();
  });

  it('ignores other channels and malformed messages', () => {
    const svc = new SessionCacheSyncService();
    svc.cache = new SessionCache(15_000);
    svc.cache.set('k', session('u1'), svc.cache.currentEpoch());
    svc.onMessage('other', 'x u1');
    svc.onMessage(SESSION_CACHE_CHANNEL, 'garbage');
    expect(svc.cache.get('k')).not.toBeNull();
    svc.onMessage(SESSION_CACHE_CHANNEL, 'someone-else u1');
    expect(svc.cache.get('k')).toBeNull();
  });

  it('does nothing without Redis', async () => {
    const prev = process.env.REDIS_URL;
    delete process.env.REDIS_URL;
    const svc = new SessionCacheSyncService();
    svc.cache = new SessionCache(15_000);
    await svc.onModuleInit();
    expect(svc.cache.onInvalidate).toBeNull();
    if (prev !== undefined) process.env.REDIS_URL = prev;
  });

  it('relays device-cache drops too (perf PR 2): a revoke on one instance is seen on the others', async () => {
    const make = bus();
    const a = await instance(make);
    const b = await instance(make);
    const rec = (id: string) => ({
      id,
      restaurantId: 'r-1',
      userId: null,
      kind: 'shared',
      mode: 'counter',
      publicKey: 'k',
      keyAlgorithm: 'ed25519',
      revokedAt: null,
      wipeRequestedAt: null,
    });
    b.devices.set('d-1', rec('d-1'), b.devices.currentEpoch());
    b.devices.set('d-2', rec('d-2'), b.devices.currentEpoch());
    b.cache.set('k1', session('d-1'), b.cache.currentEpoch());

    a.devices.invalidate('d-1');
    await new Promise((r) => setImmediate(r));
    expect(b.devices.get('d-1')).toBeNull();
    expect(b.devices.get('d-2')).not.toBeNull();
    // A device message never touches the session cache (and vice versa).
    expect(b.cache.get('k1')).not.toBeNull();

    a.devices.invalidate(null);
    await new Promise((r) => setImmediate(r));
    expect(b.devices.get('d-2')).toBeNull();
    await a.onModuleDestroy();
    await b.onModuleDestroy();
  });
});
