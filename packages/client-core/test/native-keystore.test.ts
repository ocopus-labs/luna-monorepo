import { createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { CLIENT_HEADER, DEVICE_HEADERS, deviceSigningPayload } from '@ocopus/domain/browser';
import {
  createBearerTransport,
  deferredBridge,
  detectRuntime,
  isCapacitorRuntime,
  keystoreStores,
  type NativeDeviceBridge,
  type NativeDeviceKeyInfo,
} from '../src/index';

/** What the API does (`device-auth.ts` `verifyDeviceSignature`) for a 64-byte P-256 signature. */
function apiVerifies(publicKeyB64: string, payload: string, signature: string): boolean {
  const key = createPublicKey({
    key: Buffer.from(publicKeyB64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const sig = Buffer.from(signature, 'base64url');
  expect(sig.length).toBe(64);
  return verify('sha256', Buffer.from(payload), { key, dsaEncoding: 'ieee-p1363' }, sig);
}

/**
 * A fake of the native bridge with the Android plugin's contract: the private
 * key stays on the "native" side, public key as base64 SPKI DER, signatures
 * as base64url raw r||s.
 */
function fakeBridge() {
  let token: string | null = null;
  let deviceId: string | null = null;
  let pair: { privateKey: KeyObject; info: NativeDeviceKeyInfo } | null = null;
  const signed: string[] = [];
  const bridge: NativeDeviceBridge = {
    getSessionToken: async () => ({ token }),
    setSessionToken: async ({ token: t }) => {
      token = t;
    },
    clearSessionToken: async () => {
      token = null;
    },
    getDeviceId: async () => ({ deviceId }),
    setDeviceId: async ({ deviceId: id }) => {
      deviceId = id;
    },
    clearDeviceId: async () => {
      deviceId = null;
    },
    getDeviceKey: async () => ({ key: pair?.info ?? null }),
    createDeviceKey: async () => {
      const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const publicKey = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
      pair = {
        privateKey: kp.privateKey,
        info: { algorithm: 'p256', publicKey, security: 'tee' },
      };
      return { key: pair.info };
    },
    clearDeviceKey: async () => {
      pair = null;
    },
    sign: async ({ payload }) => {
      if (!pair) throw new Error('no key');
      signed.push(payload);
      const sig = sign('sha256', Buffer.from(payload), {
        key: pair.privateKey,
        dsaEncoding: 'ieee-p1363',
      });
      return { signature: sig.toString('base64url') };
    },
  };
  return {
    bridge,
    signed,
    state: () => ({ token, deviceId, hasKey: !!pair }),
  };
}

const API = 'http://localhost:3020';

describe('keystore stores over the native bridge (NAT-03)', () => {
  it('enrol, keep the token natively, then sign with the device id; the API verifies', async () => {
    const fake = fakeBridge();
    const stores = keystoreStores(fake.bridge);
    const transport = createBearerTransport({
      ...stores,
      platform: 'android',
      deviceName: async () => 'Luna on Pixel Tablet',
      appVersion: async () => '0.1.0',
      client: () => 'android/0.1.0',
      now: () => 1_791_900_000_000,
    });

    const seen: Request[] = [];
    const signIn = vi.fn(async (req: Request) => {
      seen.push(req);
      return new Response('{}', {
        headers: { 'set-auth-token': 'tok.sig', 'x-ocopus-device-id': 'dev-9' },
      });
    }) as unknown as typeof fetch;
    await transport.wrap(signIn)(`${API}/api/auth/sign-in/email`, { method: 'POST' });

    const enrol = seen[0];
    const key = (await stores.keys.load())!;
    expect(enrol.headers.get(DEVICE_HEADERS.id)).toBe('enroll');
    expect(enrol.headers.get(DEVICE_HEADERS.key)).toBe(`p256:${key.publicKey}`);
    expect(decodeURIComponent(enrol.headers.get(DEVICE_HEADERS.name)!)).toBe(
      'Luna on Pixel Tablet',
    );
    expect(enrol.headers.get(DEVICE_HEADERS.appVersion)).toBe('0.1.0');
    expect(enrol.headers.get(CLIENT_HEADER)).toBe('android/0.1.0');
    expect(
      apiVerifies(
        key.publicKey,
        deviceSigningPayload({
          deviceId: 'enroll',
          timestamp: enrol.headers.get(DEVICE_HEADERS.timestamp)!,
          method: 'POST',
          path: '/api/auth/sign-in/email',
        }),
        enrol.headers.get(DEVICE_HEADERS.signature)!,
      ),
    ).toBe(true);
    // The token and id went to the native side, nowhere else.
    expect(fake.state()).toEqual({ token: 'tok.sig', deviceId: 'dev-9', hasKey: true });

    const next = vi.fn(async (req: Request) => {
      seen.push(req);
      return new Response('{}');
    }) as unknown as typeof fetch;
    await transport.wrap(next)(`${API}/api/v1/business/b1/pos/menu?x=1`);
    const call = seen[1];
    expect(call.headers.get('authorization')).toBe('Bearer tok.sig');
    expect(call.headers.get(DEVICE_HEADERS.id)).toBe('dev-9');
    expect(call.headers.get(DEVICE_HEADERS.key)).toBeNull();
    expect(call.headers.get(CLIENT_HEADER)).toBe('android/0.1.0');
    expect(
      apiVerifies(
        key.publicKey,
        deviceSigningPayload({
          deviceId: 'dev-9',
          timestamp: call.headers.get(DEVICE_HEADERS.timestamp)!,
          method: 'GET',
          path: '/api/v1/business/b1/pos/menu',
        }),
        call.headers.get(DEVICE_HEADERS.signature)!,
      ),
    ).toBe(true);
  });

  it('caches the key, creates it only once, and a revoked device retires it natively', async () => {
    const fake = fakeBridge();
    const getKey = vi.spyOn(fake.bridge, 'getDeviceKey');
    const createKey = vi.spyOn(fake.bridge, 'createDeviceKey');
    const stores = keystoreStores(fake.bridge);
    await stores.tokens.set('t.s');
    await stores.deviceIds.set('dev-1');
    const transport = createBearerTransport({ ...stores, platform: 'android' });
    const ok = vi.fn(async () => new Response('{}')) as unknown as typeof fetch;
    await transport.wrap(ok)(`${API}/api/v1/account/profile`);
    await transport.wrap(ok)(`${API}/api/v1/account/profile`);
    expect(createKey).toHaveBeenCalledTimes(1);
    expect(getKey).toHaveBeenCalledTimes(1);

    const revoked = vi.fn(
      async () => new Response(JSON.stringify({ code: 'DEVICE_REVOKED' }), { status: 401 }),
    ) as unknown as typeof fetch;
    await transport.wrap(revoked)(`${API}/api/v1/account/profile`);
    expect(fake.state()).toEqual({ token: null, deviceId: null, hasKey: false });
    expect(await stores.keys.load()).toBeNull();
  });

  it('parallel first requests share one new key (no create race)', async () => {
    const fake = fakeBridge();
    const createKey = vi.spyOn(fake.bridge, 'createDeviceKey');
    const stores = keystoreStores(fake.bridge);
    const transport = createBearerTransport({ ...stores, platform: 'android' });
    const seen: Request[] = [];
    const ok = vi.fn(async (req: Request) => {
      seen.push(req);
      return new Response('{}');
    }) as unknown as typeof fetch;
    const wrapped = transport.wrap(ok);
    await Promise.all([1, 2, 3, 4].map((n) => wrapped(`${API}/api/v1/x/${n}`)));
    expect(createKey).toHaveBeenCalledTimes(1);
    const key = (await stores.keys.load())!;
    for (const req of seen) {
      expect(
        apiVerifies(
          key.publicKey,
          deviceSigningPayload({
            deviceId: 'enroll',
            timestamp: req.headers.get(DEVICE_HEADERS.timestamp)!,
            method: 'GET',
            path: new URL(req.url).pathname,
          }),
          req.headers.get(DEVICE_HEADERS.signature)!,
        ),
      ).toBe(true);
    }
  });

  it('reports a 426 (app build too old) to the app', async () => {
    const fake = fakeBridge();
    const onClientTooOld = vi.fn();
    const transport = createBearerTransport({
      ...keystoreStores(fake.bridge),
      platform: 'android',
      onClientTooOld,
    });
    const old = vi.fn(
      async () => new Response(JSON.stringify({ code: 'CLIENT_TOO_OLD' }), { status: 426 }),
    ) as unknown as typeof fetch;
    const res = await transport.wrap(old)(`${API}/api/v1/account/profile`);
    expect(res.status).toBe(426);
    expect(onClientTooOld).toHaveBeenCalledTimes(1);
  });

  it('a failing lazy header value is skipped, not fatal', async () => {
    const fake = fakeBridge();
    const transport = createBearerTransport({
      ...keystoreStores(fake.bridge),
      platform: 'android',
      client: async () => {
        throw new Error('plugin missing');
      },
    });
    let seen: Request | undefined;
    const ok = vi.fn(async (req: Request) => {
      seen = req;
      return new Response('{}');
    }) as unknown as typeof fetch;
    await transport.wrap(ok)(`${API}/api/v1/account/profile`);
    expect(seen!.headers.get(CLIENT_HEADER)).toBeNull();
  });
});

describe('deferredBridge', () => {
  it('loads the implementation once, on first use, and retries a failed load', async () => {
    const fake = fakeBridge();
    let attempts = 0;
    const load = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('chunk failed');
      return fake.bridge;
    });
    const bridge = deferredBridge(load);
    expect(load).not.toHaveBeenCalled();
    await expect(bridge.getDeviceId()).rejects.toThrow('chunk failed');
    await bridge.setDeviceId({ deviceId: 'dev-2' });
    expect(await bridge.getDeviceId()).toEqual({ deviceId: 'dev-2' });
    const stores = keystoreStores(bridge);
    expect((await stores.keys.create()).algorithm).toBe('p256');
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('per-request native cost (perf plan §2.6.5 to §2.6.8)', () => {
  /** The Android plugin's `signRequest`: sign + the token in one call; `GATE` when it must prompt. */
  function withSignRequest(fake: ReturnType<typeof fakeBridge>, gate = { locked: false }) {
    const calls = { signRequest: 0, getSessionToken: 0, getDeviceId: 0, sign: 0 };
    const bridge: NativeDeviceBridge = {
      ...fake.bridge,
      getSessionToken: async () => {
        calls.getSessionToken += 1;
        return fake.bridge.getSessionToken();
      },
      getDeviceId: async () => {
        calls.getDeviceId += 1;
        return fake.bridge.getDeviceId();
      },
      sign: async (o) => {
        calls.sign += 1;
        return fake.bridge.sign(o);
      },
      signRequest: async ({ payload }) => {
        calls.signRequest += 1;
        if (gate.locked) throw Object.assign(new Error('Biometric gate locked'), { code: 'GATE' });
        const { signature } = await fake.bridge.sign({ payload });
        return { signature, token: (await fake.bridge.getSessionToken()).token };
      },
    };
    return { bridge, calls };
  }

  async function signedIn(bridge: NativeDeviceBridge, clock: { t: number }) {
    await bridge.setSessionToken({ token: 'tok.sig' });
    await bridge.setDeviceId({ deviceId: 'dev-1' });
    await bridge.createDeviceKey();
    return createBearerTransport({
      ...keystoreStores(bridge),
      platform: 'android',
      now: () => clock.t,
    });
  }

  const seen: Request[] = [];
  const ok = (async (req: Request) => {
    seen.push(req);
    return new Response('{}');
  }) as unknown as typeof fetch;

  it('one native call per request: signature and token together, the device id read once', async () => {
    const fake = fakeBridge();
    const { bridge, calls } = withSignRequest(fake);
    const transport = await signedIn(bridge, { t: 1_791_900_000_000 });
    seen.length = 0;
    await transport.wrap(ok)(`${API}/api/v1/business/b1/orders`);
    await transport.wrap(ok)(`${API}/api/v1/business/b1/tables`);
    expect(calls).toMatchObject({ signRequest: 2, getSessionToken: 0, sign: 0, getDeviceId: 1 });
    const { key } = await bridge.getDeviceKey();
    for (const req of seen) {
      expect(req.headers.get('authorization')).toBe('Bearer tok.sig');
      const payload = deviceSigningPayload({
        deviceId: 'dev-1',
        timestamp: req.headers.get(DEVICE_HEADERS.timestamp)!,
        method: 'GET',
        path: new URL(req.url).pathname,
      });
      expect(apiVerifies(key!.publicKey, payload, req.headers.get(DEVICE_HEADERS.signature)!)).toBe(
        true,
      );
    }
  });

  it('reuses a signature for the same method and path for 60 s, then signs afresh', async () => {
    const fake = fakeBridge();
    const { bridge, calls } = withSignRequest(fake);
    const clock = { t: 1_791_900_000_000 };
    const transport = await signedIn(bridge, clock);
    seen.length = 0;
    const url = `${API}/api/v1/business/b1/orders/counts`;
    await transport.wrap(ok)(url);
    clock.t += 59_000;
    await transport.wrap(ok)(url);
    // The same path with another method is signed on its own.
    await transport.wrap(ok)(url, { method: 'POST' });
    expect(calls.signRequest).toBe(2);
    // A reused signature still asks for the token (the PIN lock gates it).
    expect(calls.getSessionToken).toBe(1);
    expect(seen[1]!.headers.get(DEVICE_HEADERS.signature)).toBe(
      seen[0]!.headers.get(DEVICE_HEADERS.signature),
    );
    expect(seen[1]!.headers.get(DEVICE_HEADERS.timestamp)).toBe(
      seen[0]!.headers.get(DEVICE_HEADERS.timestamp),
    );
    clock.t += 2_000;
    await transport.wrap(ok)(url);
    expect(calls.signRequest).toBe(3);
    expect(seen[3]!.headers.get(DEVICE_HEADERS.timestamp)).toBe(String(clock.t));
  });

  it('a locked PIN gate rejects the request, as getSessionToken did', async () => {
    const fake = fakeBridge();
    const { bridge } = withSignRequest(fake);
    const transport = await signedIn(bridge, { t: 1_791_900_000_000 });
    bridge.signRequest = async () => {
      throw Object.assign(new Error('Enter your PIN to carry on.'), { code: 'LOCKED' });
    };
    await expect(transport.wrap(ok)(`${API}/api/v1/business/b1/orders`)).rejects.toMatchObject({
      code: 'LOCKED',
    });
  });

  it('the biometric gate falls back to sign + getSessionToken, which prompt', async () => {
    const fake = fakeBridge();
    const { bridge, calls } = withSignRequest(fake, { locked: true });
    const transport = await signedIn(bridge, { t: 1_791_900_000_000 });
    seen.length = 0;
    await transport.wrap(ok)(`${API}/api/v1/business/b1/orders`);
    expect(calls).toMatchObject({ signRequest: 1, sign: 1, getSessionToken: 1 });
    expect(seen[0]!.headers.get('authorization')).toBe('Bearer tok.sig');
  });

  it('the device id cache follows set and clear', async () => {
    const fake = fakeBridge();
    const { bridge, calls } = withSignRequest(fake);
    const { deviceIds } = keystoreStores(bridge);
    expect(await deviceIds.get()).toBeNull();
    await deviceIds.set('dev-9');
    expect(await deviceIds.get()).toBe('dev-9');
    await deviceIds.clear();
    expect(await deviceIds.get()).toBeNull();
    expect(calls.getDeviceId).toBe(1);
  });

  it('a shell without signRequest (the desktop app) keeps the two calls', async () => {
    const fake = fakeBridge();
    const transport = await signedIn(
      deferredBridge(async () => fake.bridge),
      { t: 1_791_900_000_000 },
    );
    seen.length = 0;
    await transport.wrap(ok)(`${API}/api/v1/business/b1/orders`);
    expect(seen[0]!.headers.get('authorization')).toBe('Bearer tok.sig');
    expect(fake.signed).toHaveLength(1);
  });
});

describe('detectRuntime (native-apps-brief §4.1)', () => {
  it('tells Capacitor (native only), Tauri and the plain web apart', () => {
    const cap = (platform: string, native = true) => ({
      Capacitor: { isNativePlatform: () => native, getPlatform: () => platform },
    });
    expect(detectRuntime(cap('android'))).toBe('capacitor-android');
    expect(detectRuntime(cap('ios'))).toBe('capacitor-ios');
    expect(detectRuntime(cap('web', false))).toBe('web');
    expect(detectRuntime({ __TAURI_INTERNALS__: {} })).toBe('tauri');
    expect(detectRuntime({})).toBe('web');
    expect(detectRuntime(undefined)).toBe('web');
    expect(isCapacitorRuntime('capacitor-android')).toBe(true);
    expect(isCapacitorRuntime('tauri')).toBe(false);
  });
});
