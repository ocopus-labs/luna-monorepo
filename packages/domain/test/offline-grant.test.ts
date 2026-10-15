import { describe, expect, it } from 'vitest';
import {
  base64UrlDecode,
  base64UrlEncode,
  canonicalJson,
  utf8Decode,
  utf8Encode,
} from '../src/canonical';
import {
  DEFAULT_OFFLINE_SETTINGS,
  decodeOfflineGrant,
  nextDeviceCode,
  offlineCapsFor,
  offlineGrantLimitsOf,
  offlineGrantSigningInput,
  offlineGrantStaffEntry,
  offlineSettingsOf,
  verifyOfflineGrant,
  type OfflineGrantClaims,
  type OfflineGrantHeader,
  type OfflineGrantPublicKey,
} from '../src/offline-grant';

// WebCrypto without DOM types (the package compiles with `types: []`).
interface TestSubtle {
  generateKey(alg: { name: 'Ed25519' }, extractable: boolean, usages: string[]): Promise<{
    publicKey: unknown;
    privateKey: unknown;
  }>;
  exportKey(format: 'raw', key: unknown): Promise<ArrayBuffer>;
  sign(alg: { name: 'Ed25519' }, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}
const subtle = (globalThis as unknown as { crypto: { subtle: TestSubtle } }).crypto.subtle;

async function keyPair(kid: string) {
  const { publicKey, privateKey } = await subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ]);
  const raw = new Uint8Array(await subtle.exportKey('raw', publicKey));
  const pub: OfflineGrantPublicKey = {
    kid,
    kty: 'OKP',
    crv: 'Ed25519',
    alg: 'EdDSA',
    x: base64UrlEncode(raw),
  };
  const signToken = async (header: OfflineGrantHeader, claims: OfflineGrantClaims) => {
    const input = offlineGrantSigningInput(header, claims);
    const sig = new Uint8Array(await subtle.sign({ name: 'Ed25519' }, privateKey, utf8Encode(input)));
    return `${input}.${base64UrlEncode(sig)}`;
  };
  return { pub, signToken };
}

const IAT = 1_792_000_000; // seconds
const settings = offlineSettingsOf({});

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

const header = (kid = 'k1'): OfflineGrantHeader => ({ alg: 'EdDSA', kid, typ: 'offline-grant+v1' });

describe('canonical encoding', () => {
  it('sorts keys at every depth and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } })).toBe(
      '{"a":{"d":[3,{"y":2,"z":1}]},"b":1}',
    );
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it('refuses values JSON cannot carry', () => {
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
    expect(() => canonicalJson({ a: () => 1 })).toThrow();
    expect(() => canonicalJson({ a: 1n })).toThrow();
  });

  it('round-trips UTF-8 and base64url, with one accepted spelling', () => {
    const text = 'Meera — चाय ☕ 😀';
    const bytes = utf8Encode(text);
    expect(utf8Decode(bytes)).toBe(text);
    const b64 = base64UrlEncode(bytes);
    expect(b64).not.toMatch(/[+/=]/);
    expect(utf8Decode(base64UrlDecode(b64)!)).toBe(text);
    for (const n of [0, 1, 2, 3, 4, 5, 31, 32, 33]) {
      const arr = Uint8Array.from({ length: n }, (_, i) => (i * 37) & 0xff);
      expect(Array.from(base64UrlDecode(base64UrlEncode(arr))!)).toEqual(Array.from(arr));
    }
    expect(base64UrlDecode('ab=')).toBeNull();
    expect(base64UrlDecode('a+b/')).toBeNull();
    expect(base64UrlDecode('A')).toBeNull();
    expect(base64UrlDecode('AA')).not.toBeNull();
    expect(base64UrlDecode('AB')).toBeNull();
    expect(base64UrlDecode('AF')).toBeNull(); // non-zero trailing bits
    expect(utf8Decode(Uint8Array.from([0xc3]))).toBeNull();
    expect(utf8Decode(Uint8Array.from([0xed, 0xa0, 0x80]))).toBeNull(); // surrogate
  });
});

describe('offline settings', () => {
  it('defaults to the approved values', () => {
    expect(offlineSettingsOf(null)).toEqual({
      enabled: true,
      windowHours: 72,
      cashPerPeriod: 50_000,
      upiPerTxn: 10_000,
      tenders: ['cash', 'card_terminal', 'upi_unverified'],
      approveMaxPct: 50,
      approveMaxPerOrder: 2_000,
      approvePerPeriod: 10_000,
    });
    expect(offlineSettingsOf({ offline: 'junk' })).toEqual(DEFAULT_OFFLINE_SETTINGS);
  });

  it('keeps valid values and falls back on out-of-range ones', () => {
    const s = offlineSettingsOf({
      offline: {
        enabled: false,
        windowHours: 24,
        cashPerPeriod: 20_000,
        tenders: ['upi_unverified', 'cash', 'gateway'],
        approveMaxPct: 30,
      },
    });
    expect(s).toMatchObject({
      enabled: false,
      windowHours: 24,
      cashPerPeriod: 20_000,
      tenders: ['cash', 'upi_unverified'],
      approveMaxPct: 30,
    });
    // Out of range is clamped into the bounds, never loosened to a default.
    expect(offlineSettingsOf({ offline: { windowHours: 23 } }).windowHours).toBe(24);
    expect(offlineSettingsOf({ offline: { windowHours: 121 } }).windowHours).toBe(120);
    expect(offlineSettingsOf({ offline: { windowHours: 30.5 } }).windowHours).toBe(30);
    expect(offlineSettingsOf({ offline: { upiPerTxn: -1 } }).upiPerTxn).toBe(0);
    expect(offlineSettingsOf({ offline: { cashPerPeriod: 1_500_000 } }).cashPerPeriod).toBe(1_000_000);
    expect(offlineSettingsOf({ offline: { approveMaxPct: 120 } }).approveMaxPct).toBe(100);
    expect(offlineSettingsOf({ offline: { approvePerPeriod: 99.999 } }).approvePerPeriod).toBe(99.99);
    // Wrong types take the default.
    expect(offlineSettingsOf({ offline: { cashPerPeriod: '5000' } }).cashPerPeriod).toBe(50_000);
  });

  it('starts a non-INR business with offline off and no unverified UPI (the defaults are rupees)', () => {
    expect(offlineSettingsOf({}, 'INR')).toEqual(DEFAULT_OFFLINE_SETTINGS);
    expect(offlineSettingsOf({}, 'usd')).toMatchObject({
      enabled: false,
      tenders: ['cash', 'card_terminal'],
    });
    // The owner's explicit choices still win.
    expect(
      offlineSettingsOf({ offline: { enabled: true, tenders: ['cash'] } }, 'AED'),
    ).toMatchObject({ enabled: true, tenders: ['cash'] });
  });
});

describe('offline caps per role', () => {
  it('STAFF caps exclude approval and void after KOT', () => {
    expect(offlineCapsFor('staff', settings)).toEqual({
      orders: true,
      voidAfterKot: false,
      discountPct: 20,
      discountMaxAmount: 0,
      tenders: ['cash', 'card_terminal', 'upi_unverified'],
      approveOffline: false,
      approveMaxPct: 0,
      approveMaxAmount: 0,
    });
  });

  it('MANAGER and owners may approve within the limits', () => {
    for (const role of ['manager', 'restaurant_owner', 'franchise_owner']) {
      expect(offlineCapsFor(role, settings)).toMatchObject({
        voidAfterKot: true,
        discountPct: 50,
        discountMaxAmount: 2_000,
        approveOffline: true,
        approveMaxPct: 50,
        approveMaxAmount: 2_000,
      });
    }
  });

  it('a manager above 20 % stays within the owner limits, and a 0 limit turns approval off', () => {
    const tight = offlineSettingsOf({ offline: { approveMaxPct: 10 } });
    expect(offlineCapsFor('manager', tight)).toMatchObject({
      discountPct: 20,
      discountMaxAmount: 0,
      approveOffline: true,
      approveMaxPct: 10,
    });
    const smallPeriod = offlineSettingsOf({ offline: { approvePerPeriod: 500 } });
    expect(offlineCapsFor('manager', smallPeriod)!.discountMaxAmount).toBe(500);
    for (const off of [{ approveMaxPct: 0 }, { approveMaxPerOrder: 0 }, { approvePerPeriod: 0 }]) {
      expect(offlineCapsFor('manager', offlineSettingsOf({ offline: off }))).toMatchObject({
        discountPct: 20,
        discountMaxAmount: 0,
        approveOffline: false,
        approveMaxPct: 0,
        approveMaxAmount: 0,
      });
    }
  });

  it('accountants and support get nothing', () => {
    expect(offlineCapsFor('accountant', settings)).toBeNull();
    expect(offlineCapsFor('super_admin', settings)).toBeNull();
    expect(offlineCapsFor('viewer', settings)).toBeNull();
  });
});

describe('verifyOfflineGrant', () => {
  const now = IAT * 1000 + 60_000;

  it('accepts a grant signed by a published key', async () => {
    const k = await keyPair('k1');
    const token = await k.signToken(header(), claims());
    const r = await verifyOfflineGrant(token, [k.pub], { now, deviceId: 'dev-1', businessId: 'biz-1' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.claims.staff.map((s) => s.uid)).toEqual(['u-mgr', 'u-staff']);
      expect(offlineGrantStaffEntry(r.claims, 'u-staff')?.caps.approveOffline).toBe(false);
      expect(offlineGrantStaffEntry(r.claims, 'u-gone')).toBeNull();
    }
  });

  it('refuses any tampering with the claims, header or signature', async () => {
    const k = await keyPair('k1');
    const token = await k.signToken(header(), claims());
    const [h, p, s] = token.split('.');
    const edit = (c: OfflineGrantClaims) =>
      base64UrlEncode(utf8Encode(canonicalJson(c)));
    const longer = `${h}.${edit(claims({ exp: IAT + 999 * 3600 }))}.${s}`;
    const promoted = claims();
    promoted.staff[1] = { ...promoted.staff[1], caps: { ...promoted.staff[1].caps, approveOffline: true } };
    const raised = `${h}.${edit(promoted)}.${s}`;
    const flipped = `${h}.${p}.${s.slice(0, -2)}${s.endsWith('AA') ? 'BA' : 'AA'}`;
    for (const bad of [longer, raised, flipped]) {
      const r = await verifyOfflineGrant(bad, [k.pub], { now });
      expect(r).toEqual({ ok: false, reason: 'bad_signature' });
    }
    // Re-encoding the same claims with different key order changes the bytes.
    const reordered = `${h}.${base64UrlEncode(utf8Encode(JSON.stringify({ ...claims(), iss: 'luna' })))}.${s}`;
    expect((await verifyOfflineGrant(reordered, [k.pub], { now })).ok).toBe(false);
  });

  it('refuses unknown keys and keeps working across a rotation', async () => {
    const oldKey = await keyPair('k1');
    const newKey = await keyPair('k2');
    const oldToken = await oldKey.signToken(header('k1'), claims());
    const newToken = await newKey.signToken(header('k2'), claims());
    const published = [newKey.pub, oldKey.pub];
    expect((await verifyOfflineGrant(oldToken, published, { now })).ok).toBe(true);
    expect((await verifyOfflineGrant(newToken, published, { now })).ok).toBe(true);
    expect(await verifyOfflineGrant(oldToken, [newKey.pub], { now })).toEqual({
      ok: false,
      reason: 'unknown_key',
    });
    // A key published under the right kid but the wrong bytes.
    const forged = await verifyOfflineGrant(oldToken, [{ ...newKey.pub, kid: 'k1' }], { now });
    expect(forged).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('checks the time window and the audience', async () => {
    const k = await keyPair('k1');
    const token = await k.signToken(header(), claims());
    const exp = (IAT + 72 * 3600) * 1000;
    expect(await verifyOfflineGrant(token, [k.pub], { now: exp })).toEqual({ ok: false, reason: 'expired' });
    expect((await verifyOfflineGrant(token, [k.pub], { now: exp - 1 })).ok).toBe(true);
    expect(await verifyOfflineGrant(token, [k.pub], { now: IAT * 1000 - 6 * 60_000 })).toEqual({
      ok: false,
      reason: 'not_yet_valid',
    });
    expect((await verifyOfflineGrant(token, [k.pub], { now: IAT * 1000 - 4 * 60_000 })).ok).toBe(true);
    expect(await verifyOfflineGrant(token, [k.pub], { now, deviceId: 'dev-2' })).toEqual({
      ok: false,
      reason: 'wrong_device',
    });
    expect(await verifyOfflineGrant(token, [k.pub], { now, businessId: 'biz-2' })).toEqual({
      ok: false,
      reason: 'wrong_business',
    });
  });

  it('refuses malformed tokens', async () => {
    const k = await keyPair('k1');
    const token = await k.signToken(header(), claims());
    const [, p, s] = token.split('.');
    const noneAlg = `${base64UrlEncode(utf8Encode(canonicalJson({ alg: 'none', kid: 'k1', typ: 'offline-grant+v1' })))}.${p}.${s}`;
    for (const bad of [undefined, 42, '', 'a.b', `${token}.x`, noneAlg, 'x'.repeat(70_000)]) {
      expect(await verifyOfflineGrant(bad, [k.pub], { now })).toEqual({ ok: false, reason: 'malformed' });
    }
    expect(decodeOfflineGrant(token)?.claims.jti).toBe('g-1');
  });
});

describe('nextDeviceCode (OFF-04, §7.1)', () => {
  it('hands out letters, never C, D, H, I or O, then pairs', () => {
    expect(nextDeviceCode([])).toBe('A');
    expect(nextDeviceCode(['A ', 'b'])).toBe('E');
    const singles = 'ABEFGJKLMNPQRSTUVWXYZ'.split('');
    expect(nextDeviceCode(singles)).toBe('AA');
    expect(nextDeviceCode([...singles, 'AA'])).toBe('AB');
    for (const bad of ['C', 'D', 'H', 'I', 'O']) expect(singles).not.toContain(bad);
  });
});
