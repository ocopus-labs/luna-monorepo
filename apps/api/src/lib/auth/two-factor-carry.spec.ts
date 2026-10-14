import { TWO_FACTOR_PENDING_HEADER } from '@ocopus/domain';
import {
  DEVICE_ENROLL_HEADER,
  DEVICE_VERIFIED_HEADER,
  deviceEnrollStamp,
  deviceVerifiedStamp,
} from './device-auth';
import {
  TWO_FACTOR_CARRY_PATHS,
  deviceBinding,
  openTwoFactor,
  sealTwoFactor,
  twoFactorRequestHeaders,
} from './two-factor-carry';

const SECRET = 'test-secret-at-least-32-characters-long';
const DEVICE = '3f0c5d8e-8a4b-4c1e-9a77-1d2e3f4a5b6c';
const OTHER = '9a0c5d8e-8a4b-4c1e-9a77-1d2e3f4a5b6c';
const COOKIE = 'better-auth.two_factor';
const SESSION = 'better-auth.session_token';
const PENDING = '2fa-abcdefghijklmnopqrst.c2lnbmF0dXJl';

const enrollment = {
  keyAlgorithm: 'p256' as const,
  publicKey: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEkey',
  platform: 'android' as const,
  name: null,
  appVersion: null,
};

const device = (id = DEVICE, extra: Record<string, string> = {}) =>
  new Headers({ [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(id), ...extra });

describe('deviceBinding', () => {
  it('names the verified device, the enrolling key, or nothing', () => {
    expect(deviceBinding(device())).toBe(`device:${DEVICE}`);
    expect(
      deviceBinding(
        new Headers({ [DEVICE_ENROLL_HEADER]: deviceEnrollStamp(enrollment) }),
      ),
    ).toBe(`enroll:${enrollment.publicKey}`);
    expect(deviceBinding(new Headers())).toBeNull();
    // A forged stamp is no binding.
    expect(
      deviceBinding(
        new Headers({ [DEVICE_VERIFIED_HEADER]: `${DEVICE}.forged` }),
      ),
    ).toBeNull();
    expect(deviceBinding(undefined)).toBeNull();
  });
});

describe('sealTwoFactor / openTwoFactor', () => {
  it('round-trips for the same device', () => {
    const sealed = sealTwoFactor(PENDING, `device:${DEVICE}`, SECRET);
    expect(sealed).not.toContain(PENDING);
    expect(openTwoFactor(sealed, `device:${DEVICE}`, SECRET)).toBe(PENDING);
  });

  it('refuses another device, another secret, no binding and tampering', () => {
    const sealed = sealTwoFactor(PENDING, `device:${DEVICE}`, SECRET);
    expect(openTwoFactor(sealed, `device:${OTHER}`, SECRET)).toBeNull();
    expect(openTwoFactor(sealed, `enroll:${DEVICE}`, SECRET)).toBeNull();
    expect(openTwoFactor(sealed, `device:${DEVICE}`, 'other')).toBeNull();
    expect(openTwoFactor(sealed, null, SECRET)).toBeNull();
    const [body, mac] = sealed.split('.');
    const swapped = sealTwoFactor('2fa-other', `device:${DEVICE}`, SECRET);
    expect(
      openTwoFactor(
        `${swapped.split('.')[0]}.${mac}`,
        `device:${DEVICE}`,
        SECRET,
      ),
    ).toBeNull();
    expect(
      openTwoFactor(`${body}.x${mac}`, `device:${DEVICE}`, SECRET),
    ).toBeNull();
    expect(openTwoFactor(`${body}`, `device:${DEVICE}`, SECRET)).toBeNull();
    expect(openTwoFactor('', `device:${DEVICE}`, SECRET)).toBeNull();
    expect(
      openTwoFactor('a'.repeat(2000), `device:${DEVICE}`, SECRET),
    ).toBeNull();
  });
});

describe('twoFactorRequestHeaders', () => {
  const sealed = sealTwoFactor(PENDING, `device:${DEVICE}`, SECRET);

  it('turns the sealed header back into the cookie for the device that got it', () => {
    const h = device(DEVICE, {
      [TWO_FACTOR_PENDING_HEADER]: sealed,
      cookie: 'other=1',
      'content-type': 'application/json',
    });
    const out = twoFactorRequestHeaders(h, h, COOKIE, SECRET);
    expect(out?.get('cookie')).toBe(`${COOKIE}=${encodeURIComponent(PENDING)}`);
    expect(out?.get(TWO_FACTOR_PENDING_HEADER)).toBeNull();
    expect(out?.get('content-type')).toBe('application/json');
    // The stamp stays, so the session hook still binds the new session.
    expect(out?.get(DEVICE_VERIFIED_HEADER)).toBeTruthy();
  });

  it('keeps the session cookie the bearer step set', () => {
    const original = device(DEVICE, { [TWO_FACTOR_PENDING_HEADER]: sealed });
    const bearer = device(DEVICE, { cookie: `${SESSION}=tok.sig` });
    const out = twoFactorRequestHeaders(bearer, original, COOKIE, SECRET);
    expect(out?.get('cookie')).toContain(`${SESSION}=`);
    expect(out?.get('cookie')).toContain(`${COOKIE}=`);
  });

  it('gives another device no challenge (and drops its cookies)', () => {
    const h = device(OTHER, {
      [TWO_FACTOR_PENDING_HEADER]: sealed,
      cookie: `${COOKIE}=${PENDING}`,
    });
    const out = twoFactorRequestHeaders(h, h, COOKIE, SECRET);
    expect(out).not.toBeNull();
    expect(out?.get('cookie')).toBeNull();
  });

  it('leaves a browser request untouched', () => {
    const h = new Headers({
      [TWO_FACTOR_PENDING_HEADER]: sealed,
      cookie: `${COOKIE}=${PENDING}`,
    });
    expect(twoFactorRequestHeaders(h, h, COOKIE, SECRET)).toBeNull();
    const plain = device();
    expect(twoFactorRequestHeaders(plain, plain, COOKIE, SECRET)).toBeNull();
  });

  it('works for a phone that is enrolling', () => {
    const binding = `enroll:${enrollment.publicKey}`;
    const h = new Headers({
      [DEVICE_ENROLL_HEADER]: deviceEnrollStamp(enrollment),
      [TWO_FACTOR_PENDING_HEADER]: sealTwoFactor(PENDING, binding, SECRET),
    });
    expect(twoFactorRequestHeaders(h, h, COOKIE, SECRET)?.get('cookie')).toBe(
      `${COOKIE}=${encodeURIComponent(PENDING)}`,
    );
  });

  it('applies only to the code-step paths', () => {
    expect(TWO_FACTOR_CARRY_PATHS.has('/two-factor/verify-totp')).toBe(true);
    expect(TWO_FACTOR_CARRY_PATHS.has('/two-factor/verify-backup-code')).toBe(
      true,
    );
    expect(TWO_FACTOR_CARRY_PATHS.has('/two-factor/enable')).toBe(false);
    expect(TWO_FACTOR_CARRY_PATHS.has('/sign-in/email')).toBe(false);
  });
});
