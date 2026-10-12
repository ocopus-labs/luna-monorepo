import { generateKeyPairSync, sign, type KeyObject } from 'crypto';
import { DEVICE_LIMITS, deviceSigningPayload } from '@ocopus/domain';
import {
  DEVICE_ENROLL_HEADER,
  DEVICE_VERIFIED_HEADER,
  createDeviceAuthMiddleware,
  deviceEnrollStamp,
  deviceSessionHeaders,
  deviceVerifiedStamp,
  parseDevicePublicKey,
  readDeviceEnrollment,
  readVerifiedDevice,
  requestDevice,
  verifyDeviceSignature,
  verifyDeviceSignatureInput,
  type DeviceAuthRecord,
  type DeviceAuthResolver,
} from './device-auth';

const DEVICE_ID = '3f0c5d8e-8a4b-4c1e-9a77-1d2e3f4a5b6c';
const NOW = 1_800_000_000_000;

function ed25519() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    privateKey,
    spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    sign: (payload: string) =>
      sign(null, Buffer.from(payload), privateKey).toString('base64url'),
  };
}

function p256() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const raw = (payload: string, dsaEncoding: 'der' | 'ieee-p1363') =>
    sign('sha256', Buffer.from(payload), {
      key: privateKey,
      dsaEncoding,
    }).toString('base64url');
  return {
    privateKey,
    spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    der: (p: string) => raw(p, 'der'),
    p1363: (p: string) => raw(p, 'ieee-p1363'),
  };
}

function record(
  spki: string,
  over: Partial<DeviceAuthRecord> = {},
): DeviceAuthRecord {
  return {
    id: DEVICE_ID,
    restaurantId: 'biz-1',
    userId: null,
    kind: 'shared',
    mode: 'counter',
    publicKey: spki,
    keyAlgorithm: 'ed25519',
    revokedAt: null,
    wipeRequestedAt: null,
    ...over,
  };
}

const resolverFor = (rec: DeviceAuthRecord | null): DeviceAuthResolver => ({
  findDevice: jest.fn(async (id: string) =>
    rec && rec.id === id ? rec : null,
  ),
});

const payload = (method = 'GET', path = '/api/v1/x', ts: number = NOW) =>
  deviceSigningPayload({ deviceId: DEVICE_ID, timestamp: ts, method, path });

describe('device keys and signatures', () => {
  it('parses Ed25519 and P-256 SPKI keys of the stated algorithm only', () => {
    const e = ed25519();
    const p = p256();
    expect(parseDevicePublicKey('ed25519', e.spki)).not.toBeNull();
    expect(parseDevicePublicKey('p256', p.spki)).not.toBeNull();
    expect(parseDevicePublicKey('p256', e.spki)).toBeNull();
    expect(parseDevicePublicKey('ed25519', p.spki)).toBeNull();
    expect(parseDevicePublicKey('rsa', e.spki)).toBeNull();
    expect(
      parseDevicePublicKey(
        'ed25519',
        'not-a-key-at-all-not-a-key-at-all-not-a-key',
      ),
    ).toBeNull();
  });

  it('verifies P-256 signatures in both DER and raw r||s form', () => {
    const p = p256();
    const key = parseDevicePublicKey('p256', p.spki) as KeyObject;
    expect(verifyDeviceSignature(key, 'p256', 'hello', p.der('hello'))).toBe(
      true,
    );
    expect(verifyDeviceSignature(key, 'p256', 'hello', p.p1363('hello'))).toBe(
      true,
    );
    expect(verifyDeviceSignature(key, 'p256', 'other', p.der('hello'))).toBe(
      false,
    );
  });

  it('rejects empty, oversized and garbage signatures', () => {
    const e = ed25519();
    const key = parseDevicePublicKey('ed25519', e.spki) as KeyObject;
    expect(verifyDeviceSignature(key, 'ed25519', 'x', '')).toBe(false);
    expect(verifyDeviceSignature(key, 'ed25519', 'x', 'A'.repeat(500))).toBe(
      false,
    );
    expect(verifyDeviceSignature(key, 'ed25519', 'x', undefined)).toBe(false);
  });
});

describe('verifyDeviceSignatureInput', () => {
  it('accepts a fresh, correct signature from a registered device', async () => {
    const e = ed25519();
    const result = await verifyDeviceSignatureInput(
      resolverFor(record(e.spki)),
      {
        deviceId: DEVICE_ID,
        timestamp: String(NOW),
        signature: e.sign(payload()),
        method: 'GET',
        path: '/api/v1/x',
      },
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      device: {
        id: DEVICE_ID,
        restaurantId: 'biz-1',
        userId: null,
        kind: 'shared',
        mode: 'counter',
      },
    });
  });

  it('refuses a stale or future timestamp', async () => {
    const e = ed25519();
    const ts = NOW - DEVICE_LIMITS.signatureSkewMs - 1;
    const result = await verifyDeviceSignatureInput(
      resolverFor(record(e.spki)),
      {
        deviceId: DEVICE_ID,
        timestamp: String(ts),
        signature: e.sign(payload('GET', '/api/v1/x', ts)),
        method: 'GET',
        path: '/api/v1/x',
      },
      NOW,
    );
    expect(result).toEqual({ ok: false, code: 'DEVICE_SIGNATURE_INVALID' });
  });

  it('binds the signature to method and path', async () => {
    const e = ed25519();
    const r = resolverFor(record(e.spki));
    const sig = e.sign(payload('GET', '/api/v1/a'));
    const other = {
      deviceId: DEVICE_ID,
      timestamp: String(NOW),
      signature: sig,
    };
    expect(
      (
        await verifyDeviceSignatureInput(
          r,
          { ...other, method: 'GET', path: '/api/v1/b' },
          NOW,
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await verifyDeviceSignatureInput(
          r,
          { ...other, method: 'POST', path: '/api/v1/a' },
          NOW,
        )
      ).ok,
    ).toBe(false);
  });

  it('refuses another key, an unknown id and a malformed id without a lookup', async () => {
    const e = ed25519();
    const thief = ed25519();
    const r = resolverFor(record(e.spki));
    const base = { timestamp: String(NOW), method: 'GET', path: '/api/v1/x' };
    expect(
      (
        await verifyDeviceSignatureInput(
          r,
          { ...base, deviceId: DEVICE_ID, signature: thief.sign(payload()) },
          NOW,
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await verifyDeviceSignatureInput(
          r,
          {
            ...base,
            deviceId: '00000000-0000-4000-8000-000000000000',
            signature: e.sign(payload()),
          },
          NOW,
        )
      ).ok,
    ).toBe(false);
    await verifyDeviceSignatureInput(
      r,
      { ...base, deviceId: "x' OR 1=1", signature: 'a' },
      NOW,
    );
    expect(r.findDevice).toHaveBeenCalledTimes(2);
  });

  it('reports revocation (and the wipe flag) only after the signature verifies', async () => {
    const e = ed25519();
    const r = resolverFor(
      record(e.spki, { revokedAt: new Date(), wipeRequestedAt: new Date() }),
    );
    const base = {
      deviceId: DEVICE_ID,
      timestamp: String(NOW),
      method: 'GET',
      path: '/api/v1/x',
    };
    expect(
      await verifyDeviceSignatureInput(
        r,
        { ...base, signature: e.sign(payload()) },
        NOW,
      ),
    ).toEqual({
      ok: false,
      code: 'DEVICE_REVOKED',
      wipe: true,
    });
    expect(
      await verifyDeviceSignatureInput(
        r,
        { ...base, signature: ed25519().sign(payload()) },
        NOW,
      ),
    ).toEqual({
      ok: false,
      code: 'DEVICE_SIGNATURE_INVALID',
    });
  });

  it('verifies a personal enrolment by the key it presents', async () => {
    const e = ed25519();
    const p = deviceSigningPayload({
      deviceId: 'enroll',
      timestamp: NOW,
      method: 'POST',
      path: '/api/auth/sign-in/email',
    });
    const r = resolverFor(null);
    const ok = await verifyDeviceSignatureInput(
      r,
      {
        deviceId: 'enroll',
        timestamp: String(NOW),
        signature: e.sign(p),
        method: 'POST',
        path: '/api/auth/sign-in/email',
        key: `ed25519:${e.spki}`,
        platform: 'ios',
        name: encodeURIComponent('Asha’s phone'),
      },
      NOW,
    );
    expect(ok).toMatchObject({
      ok: true,
      enrollment: {
        keyAlgorithm: 'ed25519',
        platform: 'ios',
        name: 'Asha’s phone',
      },
    });
    const badPlatform = await verifyDeviceSignatureInput(
      r,
      {
        deviceId: 'enroll',
        timestamp: String(NOW),
        signature: e.sign(p),
        method: 'POST',
        path: '/api/auth/sign-in/email',
        key: `ed25519:${e.spki}`,
        platform: 'symbian',
      },
      NOW,
    );
    expect(badPlatform.ok).toBe(false);
    expect(r.findDevice).not.toHaveBeenCalled();
  });
});

describe('internal stamps', () => {
  it('round-trips a device stamp and refuses a forged one', () => {
    const h = new Headers({
      [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(DEVICE_ID),
    });
    expect(readVerifiedDevice(h)).toBe(DEVICE_ID);
    expect(
      readVerifiedDevice(
        new Headers({ [DEVICE_VERIFIED_HEADER]: `${DEVICE_ID}.forged` }),
      ),
    ).toBeNull();
    // A stamp for one id can't be moved to another.
    const mac = deviceVerifiedStamp(DEVICE_ID).split('.').pop();
    expect(
      readVerifiedDevice({ [DEVICE_VERIFIED_HEADER]: `other-id.${mac}` }),
    ).toBeNull();
  });

  it('round-trips an enrolment stamp', () => {
    const e = {
      keyAlgorithm: 'ed25519' as const,
      publicKey: 'k',
      platform: 'android' as const,
      name: null,
      appVersion: '1.0.0',
    };
    expect(
      readDeviceEnrollment({ [DEVICE_ENROLL_HEADER]: deviceEnrollStamp(e) }),
    ).toEqual(e);
    expect(
      readDeviceEnrollment({ [DEVICE_ENROLL_HEADER]: 'eyJ9.x' }),
    ).toBeNull();
  });

  it('builds socket session headers the bearer plugin accepts', () => {
    const h = deviceSessionHeaders('tok.sig', DEVICE_ID);
    expect(h.get('authorization')).toBe('Bearer tok.sig');
    expect(readVerifiedDevice(h)).toBe(DEVICE_ID);
  });
});

describe('createDeviceAuthMiddleware', () => {
  function run(
    rec: DeviceAuthRecord | null,
    headers: Record<string, string>,
    path = '/api/v1/x',
    method = 'GET',
  ) {
    const req = {
      method,
      originalUrl: `${path}?q=1`,
      headers: { ...headers },
    } as never as {
      headers: Record<string, string>;
    };
    const res = {
      statusCode: 0,
      body: null as unknown,
      status(c: number) {
        this.statusCode = c;
        return this;
      },
      json(b: unknown) {
        this.body = b;
      },
    };
    return new Promise<{ req: typeof req; res: typeof res; nexted: boolean }>(
      (resolve) => {
        const done = (nexted: boolean) => resolve({ req, res, nexted });
        const origJson = res.json.bind(res);
        res.json = (b: unknown) => {
          origJson(b);
          done(false);
        };
        createDeviceAuthMiddleware(resolverFor(rec))(
          req as never,
          res as never,
          () => done(true),
        );
      },
    );
  }

  it('passes a browser request through and strips forged internal headers', async () => {
    const { req, nexted } = await run(null, {
      cookie: 'a=b',
      [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(DEVICE_ID),
      [DEVICE_ENROLL_HEADER]: 'x.y',
    });
    expect(nexted).toBe(true);
    expect(req.headers[DEVICE_VERIFIED_HEADER]).toBeUndefined();
    expect(req.headers[DEVICE_ENROLL_HEADER]).toBeUndefined();
    expect(requestDevice(req)).toBeNull();
  });

  it('stamps a verified device request (path without the query)', async () => {
    const e = ed25519();
    const ts = Date.now();
    const sig = e.sign(
      deviceSigningPayload({
        deviceId: DEVICE_ID,
        timestamp: ts,
        method: 'GET',
        path: '/api/v1/x',
      }),
    );
    const { req, nexted } = await run(record(e.spki), {
      'x-ocopus-device': DEVICE_ID,
      'x-ocopus-device-ts': String(ts),
      'x-ocopus-device-sig': sig,
    });
    expect(nexted).toBe(true);
    expect(readVerifiedDevice(req.headers)).toBe(DEVICE_ID);
    expect(requestDevice(req)?.restaurantId).toBe('biz-1');
  });

  it('refuses a bad signature with 401 DEVICE_SIGNATURE_INVALID', async () => {
    const e = ed25519();
    const { res, nexted } = await run(record(e.spki), {
      'x-ocopus-device': DEVICE_ID,
      'x-ocopus-device-ts': String(Date.now()),
      'x-ocopus-device-sig': 'AAAA',
    });
    expect(nexted).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(res.body).toMatchObject({ code: 'DEVICE_SIGNATURE_INVALID' });
  });

  it('tells a revoked device to wipe', async () => {
    const e = ed25519();
    const ts = Date.now();
    const sig = e.sign(
      deviceSigningPayload({
        deviceId: DEVICE_ID,
        timestamp: ts,
        method: 'GET',
        path: '/api/v1/x',
      }),
    );
    const { res } = await run(
      record(e.spki, { revokedAt: new Date(), wipeRequestedAt: new Date() }),
      {
        'x-ocopus-device': DEVICE_ID,
        'x-ocopus-device-ts': String(ts),
        'x-ocopus-device-sig': sig,
      },
    );
    expect(res.statusCode).toBe(401);
    expect(res.body).toMatchObject({
      code: 'DEVICE_REVOKED',
      details: { wipe: true },
    });
  });
});
