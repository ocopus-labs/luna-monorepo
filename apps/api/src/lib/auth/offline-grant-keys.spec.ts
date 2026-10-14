import { generateKeyPairSync } from 'crypto';
import {
  offlineCapsFor,
  offlineGrantLimitsOf,
  offlineSettingsOf,
  verifyOfflineGrant,
  type OfflineGrantClaims,
} from '@ocopus/domain';
import {
  OFFLINE_GRANT_SIGNING_KEY_ENV,
  OFFLINE_GRANT_VERIFY_KEYS_ENV,
  loadOfflineGrantKeyring,
  parseSigningKey,
  parseVerifyKey,
  signOfflineGrant,
} from './offline-grant-keys';

/** A throwaway key generated for the test (never a real key). */
function freshKey(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    env: `${kid}:${privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')}`,
    spki: `${kid}:${publicKey.export({ type: 'spki', format: 'der' }).toString('base64')}`,
  };
}

const IAT = 1_792_000_000;
function claims(over: Partial<OfflineGrantClaims> = {}): OfflineGrantClaims {
  const s = offlineSettingsOf({});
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
    menuRevision: 3,
    taxVersion: 1,
    staff: [
      {
        uid: 'u-1',
        name: 'Sam',
        role: 'staff',
        caps: offlineCapsFor('staff', s)!,
      },
    ],
    device: { mode: 'counter' },
    limits: offlineGrantLimitsOf(s, 'INR'),
    ...over,
  };
}

const env = (vars: Record<string, string | undefined>) => (name: string) =>
  vars[name];

describe('offline grant keys', () => {
  it('loads the configured key and signs grants the domain verifier accepts', async () => {
    const k = freshKey('2026-10');
    const ring = loadOfflineGrantKeyring(
      env({ [OFFLINE_GRANT_SIGNING_KEY_ENV]: k.env }),
      true,
    );
    expect(ring.problems).toEqual([]);
    expect(ring.ephemeral).toBe(false);
    expect(ring.signing?.kid).toBe('2026-10');
    expect(ring.published).toHaveLength(1);
    // Only public material is published.
    expect(Object.keys(ring.published[0]).sort()).toEqual([
      'alg',
      'crv',
      'kid',
      'kty',
      'x',
    ]);

    const token = signOfflineGrant(claims(), ring.signing!);
    const r = await verifyOfflineGrant(token, ring.published, {
      now: IAT * 1000 + 1000,
      deviceId: 'dev-1',
      businessId: 'biz-1',
    });
    expect(r.ok).toBe(true);
  });

  it('production without a key issues nothing; development gets a throwaway key', () => {
    const prod = loadOfflineGrantKeyring(env({}), true);
    expect(prod.signing).toBeNull();
    expect(prod.published).toEqual([]);
    expect(prod.problems[0]).toMatch(/not set/);

    const dev = loadOfflineGrantKeyring(env({}), false);
    expect(dev.ephemeral).toBe(true);
    expect(dev.signing?.kid).toMatch(/^dev-[0-9a-f]{8}$/);
    expect(dev.published).toHaveLength(1);
  });

  it('refuses malformed keys without echoing them', () => {
    const bad = 'k1:bm90LWEta2V5';
    const ring = loadOfflineGrantKeyring(
      env({ [OFFLINE_GRANT_SIGNING_KEY_ENV]: bad }),
      false,
    );
    expect(ring.signing).toBeNull();
    expect(ring.problems.join(' ')).not.toContain('bm90LWEta2V5');
    expect(parseSigningKey('no-kid-separator')).toBeNull();
    expect(parseSigningKey('bad kid!:abc')).toBeNull();
    // A P-256 key is not an Ed25519 key.
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    expect(
      parseSigningKey(
        `k:${ec.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')}`,
      ),
    ).toBeNull();
    expect(parseVerifyKey('k:nonsense')).toBeNull();
  });

  it('rotation: grants signed by the old key keep verifying while it is still published', async () => {
    const oldKey = freshKey('2026-09');
    const newKey = freshKey('2026-10');

    // Release N: old key signs, new key published ahead.
    const before = loadOfflineGrantKeyring(
      env({
        [OFFLINE_GRANT_SIGNING_KEY_ENV]: oldKey.env,
        [OFFLINE_GRANT_VERIFY_KEYS_ENV]: newKey.spki,
      }),
      true,
    );
    expect(before.published.map((k) => k.kid)).toEqual(['2026-09', '2026-10']);
    const oldGrant = signOfflineGrant(claims(), before.signing!);

    // Release N+1: new key signs, old key still accepted until its grants expire.
    const after = loadOfflineGrantKeyring(
      env({
        [OFFLINE_GRANT_SIGNING_KEY_ENV]: newKey.env,
        [OFFLINE_GRANT_VERIFY_KEYS_ENV]: `${oldKey.spki}, `,
      }),
      true,
    );
    expect(after.published.map((k) => k.kid)).toEqual(['2026-10', '2026-09']);
    const newGrant = signOfflineGrant(claims({ jti: 'g-2' }), after.signing!);
    const now = IAT * 1000 + 1000;
    expect(
      (await verifyOfflineGrant(oldGrant, after.published, { now })).ok,
    ).toBe(true);
    expect(
      (await verifyOfflineGrant(newGrant, after.published, { now })).ok,
    ).toBe(true);
    // An app that only knows the old key learns the new one from grant-keys.
    expect(
      await verifyOfflineGrant(newGrant, before.published.slice(0, 1), { now }),
    ).toEqual({
      ok: false,
      reason: 'unknown_key',
    });

    // Release N+2: old key dropped.
    const done = loadOfflineGrantKeyring(
      env({ [OFFLINE_GRANT_SIGNING_KEY_ENV]: newKey.env }),
      true,
    );
    expect(await verifyOfflineGrant(oldGrant, done.published, { now })).toEqual(
      {
        ok: false,
        reason: 'unknown_key',
      },
    );
  });

  it('skips a verify key that reuses a kid with different bytes', () => {
    const a = freshKey('k1');
    const b = freshKey('k1');
    const ring = loadOfflineGrantKeyring(
      env({
        [OFFLINE_GRANT_SIGNING_KEY_ENV]: a.env,
        [OFFLINE_GRANT_VERIFY_KEYS_ENV]: `${b.spki},broken`,
      }),
      true,
    );
    expect(ring.published).toHaveLength(1);
    expect(ring.problems).toHaveLength(2);
  });

  it('accepts a raw base64url verify key', () => {
    const k = freshKey('k9');
    const ring = loadOfflineGrantKeyring(
      env({ [OFFLINE_GRANT_SIGNING_KEY_ENV]: k.env }),
      true,
    );
    const raw = parseVerifyKey(`k9:${ring.published[0].x}`);
    expect(raw).toEqual(ring.published[0]);
  });

  it('a tampered grant fails verification', async () => {
    const k = freshKey('k1');
    const ring = loadOfflineGrantKeyring(
      env({ [OFFLINE_GRANT_SIGNING_KEY_ENV]: k.env }),
      true,
    );
    const token = signOfflineGrant(claims(), ring.signing!);
    const [h, , s] = token.split('.');
    const forged = signOfflineGrant(
      claims({ exp: IAT + 999 * 3600 }),
      ring.signing!,
    ).split('.')[1];
    const r = await verifyOfflineGrant(`${h}.${forged}.${s}`, ring.published, {
      now: IAT * 1000 + 1000,
    });
    expect(r).toEqual({ ok: false, reason: 'bad_signature' });
  });
});
