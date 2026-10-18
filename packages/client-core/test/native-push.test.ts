import { describe, expect, it, vi } from 'vitest';
import {
  NATIVE_PUSH_REFRESH_MS,
  STORAGE_KEYS,
  createNativePushRegistration,
  createStaffClient,
  fetchPushConfig,
  registrationReason,
  storageKey,
  storageNativePushStore,
  storagePromptMemory,
  upsertPushSubscription,
  clearUserStorage,
  type NativePushBackend,
  type NativePushPlatform,
  type NativePushState,
  type PushPermission,
} from '../src';

function memoryAreas() {
  const make = (): Storage => {
    const m = new Map<string, string>();
    return {
      get length() {
        return m.size;
      },
      clear: () => m.clear(),
      getItem: (k) => m.get(k) ?? null,
      key: (i) => [...m.keys()][i] ?? null,
      removeItem: (k) => void m.delete(k),
      setItem: (k, v) => void m.set(k, v),
    };
  };
  return { local: make(), session: make() };
}

function harness(opts: { permission?: PushPermission; afterRequest?: PushPermission; enabled?: boolean } = {}) {
  let perm: PushPermission = opts.permission ?? 'granted';
  let token = 'fcm-token-1';
  let now = Date.parse('2026-10-13T08:00:00Z');
  let version = '0.1.0';
  const platform: NativePushPlatform = {
    checkPermission: vi.fn(async () => perm),
    requestPermission: vi.fn(async () => (perm = opts.afterRequest ?? 'granted')),
    getToken: vi.fn(async () => token),
  };
  let seq = 0;
  const backend = {
    config: vi.fn(async () => ({ enabled: opts.enabled ?? true, channels: { fcm: opts.enabled ?? true } })),
    register: vi.fn(async () => ({ id: `sub-${++seq}` })),
    enableBusiness: vi.fn(async () => undefined),
    unregister: vi.fn(async () => undefined),
  } satisfies NativePushBackend;
  const areas = memoryAreas();
  const reg = createNativePushRegistration({
    channel: 'fcm',
    platform,
    backend,
    store: storageNativePushStore(areas),
    prompts: storagePromptMemory(areas),
    devicePlatform: 'android',
    deviceLabel: async () => 'Luna on Pixel Tablet',
    appVersion: async () => version,
    deviceId: async () => 'dev-1',
    now: () => now,
    hash: async (s) => `h(${s})`,
  });
  return {
    reg,
    platform,
    backend,
    areas,
    setToken: (t: string) => (token = t),
    advance: (ms: number) => (now += ms),
    setVersion: (v: string) => (version = v),
  };
}

describe('registrationReason', () => {
  const prev: NativePushState = {
    subscriptionId: 's',
    userId: 'u1',
    tokenHash: 'h',
    appVersion: '1.0.0',
    registeredAt: 0,
    businesses: [],
  };
  const same = { userId: 'u1', tokenHash: 'h', appVersion: '1.0.0' };
  it('registers when new, on another user, a new token, a new app version or daily', () => {
    expect(registrationReason(null, same, 1)).toBe('new');
    expect(registrationReason(prev, { ...same, userId: 'u2' }, 1)).toBe('user');
    expect(registrationReason(prev, { ...same, tokenHash: 'x' }, 1)).toBe('token');
    expect(registrationReason(prev, { ...same, appVersion: '1.0.1' }, 1)).toBe('app-version');
    expect(registrationReason(prev, same, NATIVE_PUSH_REFRESH_MS)).toBe('daily');
    expect(registrationReason(prev, same, NATIVE_PUSH_REFRESH_MS - 1)).toBeNull();
  });
});

describe('native push registration', () => {
  it('permission → token → register → turn the current business on', async () => {
    const h = harness();
    await expect(h.reg.sync({ userId: 'u1', businessId: 'biz-A' })).resolves.toBe('registered');
    expect(h.backend.register).toHaveBeenCalledWith({
      channel: 'fcm',
      token: 'fcm-token-1',
      deviceLabel: 'Luna on Pixel Tablet',
      platform: 'android',
      appVersion: '0.1.0',
      deviceId: 'dev-1',
    });
    expect(h.backend.enableBusiness).toHaveBeenCalledWith('biz-A', 'sub-1');
  });

  it('stores only the token hash, never the token', async () => {
    const h = harness();
    await h.reg.sync({ userId: 'u1' });
    const raw = h.areas.local.getItem(storageKey(STORAGE_KEYS.nativePushState))!;
    expect(raw).toContain('h(fcm-token-1)');
    expect(raw).not.toContain('"fcm-token-1"');
  });

  it('does not re-register on a plain restart, nor re-enable a business it already turned on', async () => {
    const h = harness();
    await h.reg.sync({ userId: 'u1', businessId: 'biz-A' });
    await h.reg.sync({ userId: 'u1', businessId: 'biz-A' });
    expect(h.backend.register).toHaveBeenCalledTimes(1);
    expect(h.backend.enableBusiness).toHaveBeenCalledTimes(1);
    await h.reg.sync({ userId: 'u1', businessId: 'biz-B' });
    expect(h.backend.enableBusiness).toHaveBeenLastCalledWith('biz-B', 'sub-1');
  });

  it('a navigation after a full check costs no request and no token round trip (perf §2.1.2)', async () => {
    const h = harness();
    await h.reg.sync({ userId: 'u1', businessId: 'biz-A' });
    expect(h.backend.config).toHaveBeenCalledTimes(1);
    expect(h.platform.getToken).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i++) {
      await expect(h.reg.sync({ userId: 'u1', businessId: 'biz-A' })).resolves.toBe('registered');
    }
    expect(h.backend.config).toHaveBeenCalledTimes(1);
    expect(h.platform.getToken).toHaveBeenCalledTimes(1);
    expect(h.backend.register).toHaveBeenCalledTimes(1);
    // Another business, another user, or permission withdrawn: the full check again.
    await h.reg.sync({ userId: 'u1', businessId: 'biz-B' });
    expect(h.backend.config).toHaveBeenCalledTimes(2);
    expect(h.backend.enableBusiness).toHaveBeenLastCalledWith('biz-B', 'sub-1');
    vi.mocked(h.platform.checkPermission).mockResolvedValueOnce('denied').mockResolvedValueOnce('denied');
    await expect(h.reg.sync({ userId: 'u1', businessId: 'biz-B' })).resolves.toBe('denied');
    expect(h.backend.config).toHaveBeenCalledTimes(3);
  });

  it('a fresh session (sign-out) runs the full check before trusting the stored state', async () => {
    const h = harness();
    await h.reg.sync({ userId: 'u1' });
    await h.reg.signOut();
    await h.reg.sync({ userId: 'u1' });
    expect(h.backend.config).toHaveBeenCalledTimes(2);
    expect(h.backend.register).toHaveBeenCalledTimes(2);
  });

  it('refreshes on token change, app version change, sign-in as someone else and daily', async () => {
    const h = harness();
    await h.reg.sync({ userId: 'u1' });
    await h.reg.tokenChanged('fcm-token-2', { userId: 'u1' });
    expect(h.backend.register).toHaveBeenLastCalledWith(expect.objectContaining({ token: 'fcm-token-2' }));
    h.setToken('fcm-token-2');
    h.setVersion('0.2.0');
    await h.reg.sync({ userId: 'u1' });
    expect(h.backend.register).toHaveBeenCalledTimes(3);
    await h.reg.sync({ userId: 'u2' });
    expect(h.backend.register).toHaveBeenCalledTimes(4);
    h.advance(NATIVE_PUSH_REFRESH_MS);
    await h.reg.sync({ userId: 'u2' });
    expect(h.backend.register).toHaveBeenCalledTimes(5);
  });

  it('never prompts on its own; prompts once when asked at a useful moment', async () => {
    const h = harness({ permission: 'prompt' });
    await expect(h.reg.sync({ userId: 'u1' })).resolves.toBe('prompt');
    expect(h.platform.requestPermission).not.toHaveBeenCalled();
    await expect(h.reg.sync({ userId: 'u1', prompt: true })).resolves.toBe('registered');
    expect(h.platform.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('a denied prompt is never repeated', async () => {
    const h = harness({ permission: 'prompt', afterRequest: 'denied' });
    await expect(h.reg.sync({ userId: 'u1', prompt: true })).resolves.toBe('denied');
    await h.reg.sync({ userId: 'u1', prompt: true });
    expect(h.platform.requestPermission).toHaveBeenCalledTimes(1);
    expect(h.backend.register).not.toHaveBeenCalled();
  });

  it('does nothing when the server has no FCM credentials', async () => {
    const h = harness({ enabled: false });
    await expect(h.reg.sync({ userId: 'u1', prompt: true })).resolves.toBe('unavailable');
    expect(h.platform.checkPermission).not.toHaveBeenCalled();
  });

  it('sign-out deletes the server subscription first, then the local state', async () => {
    const h = harness();
    await h.reg.sync({ userId: 'u1' });
    await h.reg.signOut();
    expect(h.backend.unregister).toHaveBeenCalledWith('sub-1');
    expect(h.areas.local.getItem(storageKey(STORAGE_KEYS.nativePushState))).toBeNull();
    // The next user registers afresh.
    await h.reg.sync({ userId: 'u2' });
    expect(h.backend.register).toHaveBeenCalledTimes(2);
  });

  it('sign-out still clears locally when the server call fails or hangs', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      await h.reg.sync({ userId: 'u1' });
      h.backend.unregister.mockImplementation(() => new Promise(() => undefined));
      const done = h.reg.signOut();
      await vi.advanceTimersByTimeAsync(3000);
      await done;
      expect(h.areas.local.getItem(storageKey(STORAGE_KEYS.nativePushState))).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failure is a status, never a throw', async () => {
    const h = harness();
    h.backend.register.mockRejectedValueOnce(new Error('offline'));
    await expect(h.reg.sync({ userId: 'u1' })).resolves.toBe('error');
    await expect(h.reg.sync({ userId: 'u1' })).resolves.toBe('registered');
  });

  it('the state is a logout key; the prompt memory survives sign-out', async () => {
    const h = harness({ permission: 'prompt' });
    await h.reg.sync({ userId: 'u1', prompt: true });
    clearUserStorage(h.areas);
    expect(h.areas.local.getItem(storageKey(STORAGE_KEYS.nativePushState))).toBeNull();
    expect(h.areas.local.getItem(storageKey(STORAGE_KEYS.nativePushPrompted))).not.toBeNull();
  });
});

describe('push endpoint functions (PUSH-03)', () => {
  it('call the contract paths', async () => {
    const fetchMock = vi.fn(async (req: Request) => {
      const body = req.method === 'PUT' ? { id: 'sub-1', businessIds: [] } : { enabled: true, vapidPublicKey: null, channels: { webpush: false, fcm: true, apns: false } };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const client = createStaffClient({ baseUrl: 'https://api.example.in', fetch: fetchMock as never, onUnauthorized: () => {} });
    await expect(fetchPushConfig(client)).resolves.toMatchObject({ enabled: true });
    await upsertPushSubscription(client, {
      channel: 'fcm',
      token: 't'.repeat(40),
      deviceLabel: 'x',
      platform: 'android',
    });
    const urls = fetchMock.mock.calls.map(([r]) => `${r.method} ${new URL(r.url).pathname}`);
    expect(urls).toEqual(['GET /api/v1/push/config', 'PUT /api/v1/push/subscriptions']);
  });
});
