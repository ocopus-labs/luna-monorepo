import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DEVICE_HEADERS, devicePairingPayload, deviceSigningPayload } from '@ocopus/domain/browser';
import {
  STORAGE_KEYS,
  allowsPurchaseUi,
  clearUserStorage,
  createBearerTransport,
  detectDevicePlatform,
  isStoreDistribution,
  memoryDeviceIdStore,
  memoryDeviceKeyStore,
  memorySessionTokenStore,
  parseDistribution,
  setSocketAuthProvider,
  staffSocketAuthOptions,
  storageKey,
  webDeviceIdStore,
  webSessionTokenStore,
  type StorageAreas,
} from '../src/index';

/** What the API does (`device-auth.ts` `verifyDeviceSignature`), P-256 raw r||s. */
function apiVerifies(publicKeyB64: string, payload: string, signature: string): boolean {
  const key = createPublicKey({
    key: Buffer.from(publicKeyB64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const sig = Buffer.from(signature, 'base64url');
  return verify('sha256', Buffer.from(payload), { key, dsaEncoding: 'ieee-p1363' }, sig);
}

function memoryStorage(): Storage {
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
}

function setup(overrides: { token?: string | null; deviceId?: string | null } = {}) {
  const tokens = memorySessionTokenStore(overrides.token ?? null);
  const deviceIds = memoryDeviceIdStore(overrides.deviceId ?? null);
  const keys = memoryDeviceKeyStore();
  const transport = createBearerTransport({
    tokens,
    deviceIds,
    keys,
    platform: 'windows',
    deviceName: 'Chrome on Windows',
    now: () => 1_791_900_000_000,
  });
  return { tokens, deviceIds, keys, transport };
}

const API = 'http://localhost:3000';

describe('bearer transport (TAURI-02 over TAURI-03)', () => {
  it('signs as `enroll` with its public key before the device has an id', async () => {
    const { transport, keys } = setup();
    const seen: Request[] = [];
    const fetchImpl = vi.fn(async (req: Request) => {
      seen.push(req);
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    await transport.wrap(fetchImpl)(`${API}/api/auth/sign-in/email?x=1`, {
      method: 'POST',
      body: '{}',
      credentials: 'include',
      headers: { cookie: 'better-auth.session_token=web' },
    });
    const req = seen[0];
    const key = (await keys.load())!;
    expect(req.headers.get(DEVICE_HEADERS.id)).toBe('enroll');
    expect(req.headers.get(DEVICE_HEADERS.key)).toBe(`p256:${key.publicKey}`);
    expect(req.headers.get(DEVICE_HEADERS.platform)).toBe('windows');
    expect(decodeURIComponent(req.headers.get(DEVICE_HEADERS.name)!)).toBe('Chrome on Windows');
    expect(req.headers.get('authorization')).toBeNull();
    expect(req.headers.get('cookie')).toBeNull();
    expect(req.credentials).toBe('omit');
    expect(await req.text()).toBe('{}');
    // The signature covers the path without the query, as the API rebuilds it.
    const payload = deviceSigningPayload({
      deviceId: 'enroll',
      timestamp: req.headers.get(DEVICE_HEADERS.timestamp)!,
      method: 'POST',
      path: '/api/auth/sign-in/email',
    });
    expect(apiVerifies(key.publicKey, payload, req.headers.get(DEVICE_HEADERS.signature)!)).toBe(
      true,
    );
  });

  it('keeps the token and device id the sign-in response returns, then uses them', async () => {
    const { transport, tokens, deviceIds, keys } = setup();
    const id = '0b5c4a52-6d3f-4c1e-9a1e-2b1c3d4e5f60';
    const signIn = vi.fn(
      async () =>
        new Response('{}', {
          headers: { 'set-auth-token': 'tok.sig', 'x-ocopus-device-id': id },
        }),
    ) as unknown as typeof fetch;
    await transport.wrap(signIn)(`${API}/api/auth/sign-in/email`, { method: 'POST' });
    expect(await tokens.get()).toBe('tok.sig');
    expect(await deviceIds.get()).toBe(id);

    let next: Request | undefined;
    const call = vi.fn(async (req: Request) => {
      next = req;
      return new Response('{}');
    }) as unknown as typeof fetch;
    await transport.wrap(call)(new Request(`${API}/api/v1/business/b1/capabilities`));
    expect(next!.headers.get('authorization')).toBe('Bearer tok.sig');
    expect(next!.headers.get(DEVICE_HEADERS.id)).toBe(id);
    expect(next!.headers.get(DEVICE_HEADERS.key)).toBeNull();
    const payload = deviceSigningPayload({
      deviceId: id,
      timestamp: next!.headers.get(DEVICE_HEADERS.timestamp)!,
      method: 'GET',
      path: '/api/v1/business/b1/capabilities',
    });
    const key = (await keys.load())!;
    expect(apiVerifies(key.publicKey, payload, next!.headers.get(DEVICE_HEADERS.signature)!)).toBe(
      true,
    );
  });

  it('a removed device drops its session, id and key so the next sign-in enrols afresh', async () => {
    const { transport, tokens, deviceIds, keys } = setup({ token: 't.s', deviceId: 'dev-1' });
    await keys.create();
    const revoked = vi.fn(
      async () =>
        new Response(JSON.stringify({ statusCode: 401, code: 'DEVICE_REVOKED' }), {
          status: 401,
        }),
    ) as unknown as typeof fetch;
    const res = await transport.wrap(revoked)(`${API}/api/v1/account/profile`);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'DEVICE_REVOKED' });
    expect(await tokens.get()).toBeNull();
    expect(await deviceIds.get()).toBeNull();
    expect(await keys.load()).toBeNull();
  });

  it('an ordinary 401 leaves the device alone', async () => {
    const { transport, tokens, deviceIds } = setup({ token: 't.s', deviceId: 'dev-1' });
    const plain = vi.fn(
      async () => new Response(JSON.stringify({ code: 'UNAUTHORIZED' }), { status: 401 }),
    ) as unknown as typeof fetch;
    await transport.wrap(plain)(`${API}/api/v1/account/profile`);
    expect(await tokens.get()).toBe('t.s');
    expect(await deviceIds.get()).toBe('dev-1');
  });

  it('socket auth signs GET /socket.io, and needs both a session and an id', async () => {
    const none = setup();
    expect(await none.transport.socketAuth()).toBeNull();
    const { transport, keys } = setup({ token: 't.s', deviceId: 'dev-1' });
    const auth = (await transport.socketAuth())!;
    expect(auth).toMatchObject({ token: 't.s', deviceId: 'dev-1' });
    const payload = deviceSigningPayload({
      deviceId: 'dev-1',
      timestamp: auth.timestamp,
      method: 'GET',
      path: '/socket.io',
    });
    expect(apiVerifies((await keys.load())!.publicKey, payload, auth.signature)).toBe(true);
  });
});

describe('pairing a shared device (NAT-04)', () => {
  it('signs the normalised code with the device key, as the API verifies it', async () => {
    const { transport, keys } = setup();
    expect(await transport.pairingProof('not a code')).toBeNull();
    const proof = (await transport.pairingProof('abcd-efgh'))!;
    const key = (await keys.load())!;
    expect(proof).toMatchObject({
      code: 'ABCDEFGH',
      publicKey: key.publicKey,
      keyAlgorithm: 'p256',
      timestamp: '1791900000000',
    });
    const payload = devicePairingPayload({
      code: 'ABCDEFGH',
      timestamp: proof.timestamp,
      publicKey: key.publicKey,
    });
    expect(apiVerifies(key.publicKey, payload, proof.signature)).toBe(true);
  });

  it('adopting the paired device keeps its id and drops an earlier personal session', async () => {
    const { transport, tokens } = setup({ token: 'personal-token', deviceId: 'personal-1' });
    expect(await transport.deviceId()).toBe('personal-1');
    await transport.adoptPairedDevice('shared-9');
    expect(await transport.deviceId()).toBe('shared-9');
    expect(await tokens.get()).toBeNull();
    expect(await transport.hasSession()).toBe(false);
  });
});

describe('web stores', () => {
  it('keep the token and id under registry keys; sign-out clears the token only', async () => {
    const areas: StorageAreas = { local: memoryStorage(), session: memoryStorage() };
    const tokens = webSessionTokenStore(areas);
    const ids = webDeviceIdStore(areas);
    await tokens.set('t.s');
    await ids.set('dev-1');
    expect(areas.local!.getItem(storageKey(STORAGE_KEYS.nativeSessionToken))).toContain('t.s');
    clearUserStorage(areas);
    expect(await tokens.get()).toBeNull();
    expect(await ids.get()).toBe('dev-1');
  });
});

describe('staff socket auth options', () => {
  it('cookies by default; the bearer handshake once a provider is installed', async () => {
    expect(staffSocketAuthOptions()).toEqual({ withCredentials: true });
    setSocketAuthProvider(async () => ({ token: 't' }));
    try {
      const opts = staffSocketAuthOptions();
      expect(opts.withCredentials).toBe(false);
      const data = await new Promise((resolve) => opts.auth!(resolve));
      expect(data).toEqual({ token: 't' });
    } finally {
      setSocketAuthProvider(null);
    }
  });
});

describe('distribution (native-apps-brief §5.3)', () => {
  it('defaults to web and rejects unknown channels', () => {
    expect(parseDistribution(undefined)).toBe('web');
    expect(parseDistribution('')).toBe('web');
    expect(parseDistribution(' Play ')).toBe('play');
    expect(() => parseDistribution('steam')).toThrow(/PUBLIC_DISTRIBUTION/);
  });

  it('only the web build may show purchase UI', () => {
    expect(allowsPurchaseUi('web')).toBe(true);
    for (const d of ['play', 'appstore', 'sideload'] as const) {
      expect(allowsPurchaseUi(d)).toBe(false);
      expect(isStoreDistribution(d)).toBe(true);
    }
  });

  it('reads the device platform from the user agent', () => {
    expect(detectDevicePlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows');
    expect(detectDevicePlatform('Mozilla/5.0 (Linux; Android 15; SM-T)')).toBe('android');
    expect(detectDevicePlatform('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)')).toBe('ios');
    expect(detectDevicePlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)')).toBe('macos');
    expect(detectDevicePlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
  });
});
