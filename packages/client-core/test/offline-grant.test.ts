import { describe, expect, it, vi } from 'vitest';
import {
  base64UrlEncode,
  offlineCapsFor,
  offlineGrantLimitsOf,
  offlineGrantSigningInput,
  offlineSettingsOf,
  utf8Encode,
  type OfflineGrantClaims,
  type OfflineGrantPublicKey,
} from '@ocopus/domain/browser';
import { createStaffClient } from '../src/http/clients';
import { createMemoryAdapter } from '../src/local/memory';
import { canWriteOffline, offlineUnlockCandidates } from '../src/offline/gate';
import {
  OFFLINE_GRANT_NS,
  clearStoredGrant,
  parseGrantKeys,
  readStoredGrant,
  refreshOfflineGrant,
  trustedGrantKeys,
  verifyStoredGrant,
} from '../src/offline/grant';
import type { OfflineClockStatus, OfflinePinStatus } from '../src/offline/pin';
import { jsonEntry } from '../src/local/store';

// OFF-02c: the grant on the device (fetch, verify, store, re-verify) and the
// `canWriteOffline` gate.

interface TestSubtle {
  generateKey(
    alg: { name: 'Ed25519' },
    extractable: boolean,
    usages: string[],
  ): Promise<{
    publicKey: unknown;
    privateKey: unknown;
  }>;
  exportKey(format: 'raw', key: unknown): Promise<ArrayBuffer>;
  sign(alg: { name: 'Ed25519' }, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}
const subtle = (globalThis as unknown as { crypto: { subtle: TestSubtle } }).crypto.subtle;

const H = 3_600_000;
const IAT = 1_792_000_000;
const NOW = IAT * 1000 + 60_000;
const settings = offlineSettingsOf({});

async function signer(kid: string) {
  const { publicKey, privateKey } = await subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ]);
  const pub: OfflineGrantPublicKey = {
    kid,
    kty: 'OKP',
    crv: 'Ed25519',
    alg: 'EdDSA',
    x: base64UrlEncode(new Uint8Array(await subtle.exportKey('raw', publicKey))),
  };
  const sign = async (c: OfflineGrantClaims) => {
    const input = offlineGrantSigningInput({ alg: 'EdDSA', kid, typ: 'offline-grant+v1' }, c);
    const sig = new Uint8Array(
      await subtle.sign({ name: 'Ed25519' }, privateKey, utf8Encode(input)),
    );
    return `${input}.${base64UrlEncode(sig)}`;
  };
  return { pub, sign };
}

function claims(over: Partial<OfflineGrantClaims> = {}): OfflineGrantClaims {
  return {
    iss: 'luna',
    typ: 'offline-grant+v1',
    jti: 'g-1',
    sub: 'dev-1',
    bid: 'biz-1',
    iat: IAT,
    nbf: IAT,
    exp: IAT + 72 * 3600,
    srv: new Date(IAT * 1000).toISOString(),
    deviceCode: null,
    tz: 'Asia/Kolkata',
    fyStart: 4,
    menuRevision: 7,
    taxVersion: 2,
    staff: [
      { uid: 'u-mgr', name: 'Meera', role: 'manager', caps: offlineCapsFor('manager', settings)! },
      { uid: 'u-staff', name: 'Sam', role: 'staff', caps: offlineCapsFor('staff', settings)! },
    ],
    device: { mode: 'counter' },
    limits: offlineGrantLimitsOf(settings, 'INR'),
    ...over,
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function api(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetch = vi.fn(async (req: Request) => {
    const path = `${req.method} ${new URL(req.url).pathname}`;
    calls.push(path);
    const route = routes[path];
    if (!route) return json(404, { statusCode: 404, message: 'no' });
    return route();
  });
  return { client: createStaffClient({ baseUrl: 'https://api.test', fetch }), calls };
}

const grantResponse = (token: string) => ({
  grant: token,
  grantId: 'g-1',
  kid: 'k1',
  issuedAt: new Date(IAT * 1000).toISOString(),
  expiresAt: new Date((IAT + 72 * 3600) * 1000).toISOString(),
  serverTime: new Date(IAT * 1000).toISOString(),
  staffCount: 2,
});

const clock = (over: Partial<OfflineClockStatus> = {}): OfflineClockStatus => ({
  highWater: NOW,
  skewMs: 0,
  back: false,
  now: NOW,
  ...over,
});

const pins = (over: Partial<OfflinePinStatus> = {}): OfflinePinStatus => ({
  locked: false,
  activeUser: 'u-staff',
  sessionUser: 'u-mgr',
  set: true,
  users: [
    {
      userId: 'u-staff',
      keep: true,
      remaining: 5,
      lockedUntil: null,
      needsOnline: false,
      setAt: 0,
    },
    { userId: 'u-mgr', keep: false, remaining: 5, lockedUntil: null, needsOnline: false, setAt: 0 },
  ],
  clock: clock(),
  ...over,
});

describe('grant keys', () => {
  it('keeps only Ed25519 keys and prefers the pinned set', async () => {
    const { pub } = await signer('k1');
    expect(
      parseGrantKeys([pub, { ...pub, crv: 'P-256' }, { kid: 'bad kid', x: pub.x }, null]),
    ).toEqual([pub]);
    const other = { ...pub, kid: 'k2' };
    expect(trustedGrantKeys([pub], [other])).toEqual([other]);
    expect(trustedGrantKeys([pub], [])).toEqual([pub]);
    expect(trustedGrantKeys([pub], undefined)).toEqual([pub]);
  });
});

describe('refreshOfflineGrant', () => {
  it('fetches the keys and the grant, verifies, stores, and reports the server time', async () => {
    const { pub, sign } = await signer('k1');
    const token = await sign(claims());
    const { client, calls } = api({
      'GET /api/v1/devices/grant-keys': () => json(200, { keys: [{ ...pub, active: true }] }),
      'POST /api/v1/devices/dev-1/offline-grant': () => json(200, grantResponse(token)),
    });
    const store = createMemoryAdapter();
    const seen: number[] = [];
    const res = await refreshOfflineGrant({
      client,
      store,
      deviceId: 'dev-1',
      businessId: 'biz-1',
      now: () => NOW,
      onServerTime: (ms) => seen.push(ms),
    });
    expect(res.kind).toBe('stored');
    expect(calls).toEqual([
      'GET /api/v1/devices/grant-keys',
      'POST /api/v1/devices/dev-1/offline-grant',
    ]);
    expect(seen).toEqual([IAT * 1000]);
    const stored = await readStoredGrant(store, 'biz-1');
    expect(stored?.token).toBe(token);
    const again = await verifyStoredGrant(stored!, {
      now: NOW,
      deviceId: 'dev-1',
      businessId: 'biz-1',
    });
    expect(again.ok).toBe(true);
  });

  it('never stores a grant that fails verification (wrong key, other device)', async () => {
    const real = await signer('k1');
    const impostor = await signer('k1');
    const store = createMemoryAdapter();
    // Signed by a key that isn't the published one.
    const forged = await impostor.sign(claims());
    let { client } = api({
      'GET /api/v1/devices/grant-keys': () => json(200, { keys: [real.pub] }),
      'POST /api/v1/devices/dev-1/offline-grant': () => json(200, grantResponse(forged)),
    });
    let res = await refreshOfflineGrant({
      client,
      store,
      deviceId: 'dev-1',
      businessId: 'biz-1',
      now: () => NOW,
    });
    expect(res).toEqual({ kind: 'invalid', reason: 'bad_signature' });
    expect(await readStoredGrant(store, 'biz-1')).toBeNull();
    // Issued to another device.
    const elsewhere = await real.sign(claims({ sub: 'dev-2' }));
    ({ client } = api({
      'GET /api/v1/devices/grant-keys': () => json(200, { keys: [real.pub] }),
      'POST /api/v1/devices/dev-1/offline-grant': () => json(200, grantResponse(elsewhere)),
    }));
    res = await refreshOfflineGrant({
      client,
      store,
      deviceId: 'dev-1',
      businessId: 'biz-1',
      now: () => NOW,
    });
    expect(res).toEqual({ kind: 'invalid', reason: 'wrong_device' });
  });

  it('with pinned keys, a published impostor key is ignored', async () => {
    const real = await signer('k1');
    const impostor = await signer('k9');
    const forged = await impostor.sign(claims());
    const { client, calls } = api({
      'GET /api/v1/devices/grant-keys': () => json(200, { keys: [impostor.pub] }),
      'POST /api/v1/devices/dev-1/offline-grant': () => json(200, grantResponse(forged)),
    });
    const res = await refreshOfflineGrant({
      client,
      store: createMemoryAdapter(),
      deviceId: 'dev-1',
      businessId: 'biz-1',
      pinnedKeys: [real.pub],
      now: () => NOW,
    });
    expect(res).toEqual({ kind: 'invalid', reason: 'unknown_key' });
    expect(calls).not.toContain('GET /api/v1/devices/grant-keys');
  });

  it('a revoking refusal removes the stored grant; a role refusal or no answer keeps it', async () => {
    const { pub, sign } = await signer('k1');
    const store = createMemoryAdapter();
    const token = await sign(claims());
    await store.set(
      OFFLINE_GRANT_NS,
      'biz-1',
      jsonEntry(
        { v: 1, token, keys: [pub], storedAt: NOW },
        { buster: 'offline-grant-v1', maxAgeMs: 99 * H },
      ),
    );
    let { client } = api({
      'GET /api/v1/devices/grant-keys': () => json(200, { keys: [pub] }),
      'POST /api/v1/devices/dev-1/offline-grant': () =>
        json(403, { statusCode: 403, code: 'OFFLINE_ROLE_INELIGIBLE', message: 'no' }),
    });
    let res = await refreshOfflineGrant({
      client,
      store,
      deviceId: 'dev-1',
      businessId: 'biz-1',
      now: () => NOW,
    });
    expect(res).toEqual({ kind: 'refused', code: 'OFFLINE_ROLE_INELIGIBLE', cleared: false });
    expect(await readStoredGrant(store, 'biz-1')).not.toBeNull();
    ({ client } = api({
      'GET /api/v1/devices/grant-keys': () => json(200, { keys: [pub] }),
      'POST /api/v1/devices/dev-1/offline-grant': () =>
        json(503, { statusCode: 503, message: 'down' }),
    }));
    res = await refreshOfflineGrant({
      client,
      store,
      deviceId: 'dev-1',
      businessId: 'biz-1',
      now: () => NOW,
    });
    expect(res).toEqual({ kind: 'unreachable' });
    ({ client } = api({
      'GET /api/v1/devices/grant-keys': () => json(200, { keys: [pub] }),
      'POST /api/v1/devices/dev-1/offline-grant': () =>
        json(403, { statusCode: 403, code: 'OFFLINE_GRANT_DISABLED', message: 'off' }),
    }));
    res = await refreshOfflineGrant({
      client,
      store,
      deviceId: 'dev-1',
      businessId: 'biz-1',
      now: () => NOW,
    });
    expect(res).toEqual({ kind: 'refused', code: 'OFFLINE_GRANT_DISABLED', cleared: true });
    expect(await readStoredGrant(store, 'biz-1')).toBeNull();
    await clearStoredGrant(store);
  });

  it('an edited stored grant fails the re-verification', async () => {
    const { pub, sign } = await signer('k1');
    const token = await sign(claims());
    const [h, body, sig] = token.split('.');
    const longer = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(body.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
      ),
    );
    longer.exp += 30 * 24 * 3600;
    const edited = `${h}.${base64UrlEncode(utf8Encode(JSON.stringify(longer)))}.${sig}`;
    const res = await verifyStoredGrant(
      { v: 1, token: edited, keys: [pub], storedAt: NOW },
      { now: NOW, deviceId: 'dev-1', businessId: 'biz-1' },
    );
    expect(res).toEqual({ ok: false, reason: 'bad_signature' });
  });
});

describe('canWriteOffline', () => {
  async function verified(over: Partial<OfflineGrantClaims> = {}, now = NOW) {
    const { pub, sign } = await signer('k1');
    return verifyStoredGrant(
      { v: 1, token: await sign(claims(over)), keys: [pub], storedAt: NOW },
      { now, deviceId: 'dev-1', businessId: 'biz-1' },
    );
  }

  it('opens for an unlocked person in the grant, inside the window', async () => {
    const gate = canWriteOffline({
      native: true,
      shared: true,
      grant: await verified(),
      clock: clock(),
      pins: pins(),
    });
    expect(gate.ok).toBe(true);
    if (gate.ok) {
      expect(gate.staff.name).toBe('Sam');
      expect(gate.caps.approveOffline).toBe(false);
      expect(gate.grantId).toBe('g-1');
      expect(gate.expiringSoon).toBe(false);
    }
  });

  it('refuses the browser, personal devices and a missing grant', async () => {
    const grant = await verified();
    expect(
      canWriteOffline({ native: false, shared: true, grant, clock: clock(), pins: pins() }),
    ).toMatchObject({ ok: false, reason: 'unsupported' });
    expect(
      canWriteOffline({ native: true, shared: false, grant, clock: clock(), pins: pins() }),
    ).toMatchObject({ ok: false, reason: 'not-shared' });
    expect(
      canWriteOffline({ native: true, shared: true, grant: null, clock: clock(), pins: pins() }),
    ).toMatchObject({ ok: false, reason: 'no-grant' });
  });

  it('OFF-04b: an owner’s or manager’s own device in the app writes with its grant; the browser never does', async () => {
    const grant = await verified();
    const own = canWriteOffline({
      native: true,
      shared: false,
      personal: true,
      grant,
      clock: clock(),
      pins: pins(),
    });
    expect(own.ok).toBe(true);
    // The same person's device in a browser / PWA: nothing.
    expect(
      canWriteOffline({
        native: false,
        shared: false,
        personal: true,
        grant,
        clock: clock(),
        pins: pins(),
      }),
    ).toMatchObject({ ok: false, reason: 'unsupported' });
    // A STAFF personal device is never `personal` here: read-only.
    expect(
      canWriteOffline({
        native: true,
        shared: false,
        personal: false,
        grant,
        clock: clock(),
        pins: pins(),
      }),
    ).toMatchObject({ ok: false, reason: 'not-shared' });
    // Still needs the grant and a PIN unlock, like a till.
    expect(
      canWriteOffline({
        native: true,
        shared: false,
        personal: true,
        grant: null,
        clock: clock(),
        pins: pins(),
      }),
    ).toMatchObject({ ok: false, reason: 'no-grant' });
  });

  it('blocks writes once the clock went back, and past expiry', async () => {
    const grant = await verified();
    expect(
      canWriteOffline({
        native: true,
        shared: true,
        grant,
        clock: clock({ back: true }),
        pins: pins(),
      }),
    ).toMatchObject({
      ok: false,
      reason: 'clock-back',
    });
    const late = NOW + 73 * H;
    expect(
      canWriteOffline({
        native: true,
        shared: true,
        grant: await verified({}, late),
        clock: clock({ now: late }),
        pins: pins(),
      }),
    ).toMatchObject({ ok: false, reason: 'grant-expired' });
    const soon = IAT * 1000 + 70 * H;
    const s = canWriteOffline({
      native: true,
      shared: true,
      grant: await verified({}, soon),
      clock: clock({ now: soon }),
      pins: pins(),
    });
    expect(s.ok && s.expiringSoon).toBe(true);
  });

  it('needs someone unlocked who is in the grant', async () => {
    const grant = await verified();
    expect(
      canWriteOffline({
        native: true,
        shared: true,
        grant,
        clock: clock(),
        pins: pins({ activeUser: null }),
      }),
    ).toMatchObject({
      reason: 'not-unlocked',
    });
    expect(
      canWriteOffline({
        native: true,
        shared: true,
        grant,
        clock: clock(),
        pins: pins({ locked: true }),
      }),
    ).toMatchObject({
      reason: 'not-unlocked',
    });
    expect(
      canWriteOffline({
        native: true,
        shared: true,
        grant,
        clock: clock(),
        pins: pins({ activeUser: 'u-gone' }),
      }),
    ).toMatchObject({
      reason: 'not-in-grant',
    });
  });

  it('lists only grant staff who have a PIN on this device', async () => {
    const grant = await verified();
    if (!grant.ok) throw new Error('grant');
    expect(
      offlineUnlockCandidates(grant.claims, pins({ users: [pins().users[0]] })).map((s) => s.uid),
    ).toEqual(['u-staff']);
    expect(offlineUnlockCandidates(null, pins())).toEqual([]);
  });
});
