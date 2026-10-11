/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- hand-built Prisma mocks and jest mock args are untyped */
import {
  DAY_MS,
  assertExpiry,
  inactiveReasonOf,
  looksLikeApiKey,
  mintRawKey,
  rotatedExpiry,
  stillListed,
  truncateIp,
} from './api-key.rules';

/** The pure rules behind phase C (BE-KEY-02/05/06/12/14, D13/D15). */

const NOW = new Date('2026-10-11T06:00:00.000Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY_MS);
const ok = { minterOk: true, hasPlan: true, businessBlocked: false };

describe('mintRawKey (BE-KEY-06)', () => {
  it('shows a public id that is not part of the 128-bit secret', () => {
    const { rawKey, displayPrefix } = mintRawKey();
    expect(displayPrefix).toMatch(/^pos_k_[a-z2-9]{8}$/);
    expect(rawKey.startsWith(`${displayPrefix}_`)).toBe(true);
    const secret = rawKey.slice(displayPrefix.length + 1);
    expect(secret).toMatch(/^[0-9a-f]{32}$/);
    expect(looksLikeApiKey(rawKey)).toBe(true);
  });

  it('never repeats', () => {
    const seen = new Set(
      Array.from({ length: 200 }, () => mintRawKey().rawKey),
    );
    expect(seen.size).toBe(200);
  });

  it('old-format keys still pass the shape check', () => {
    expect(looksLikeApiKey('pos_k_' + 'a'.repeat(32))).toBe(true);
    expect(looksLikeApiKey('pos_k_short')).toBe(false);
    expect(looksLikeApiKey('sk_' + 'a'.repeat(40))).toBe(false);
    expect(looksLikeApiKey('pos_k_' + 'a'.repeat(30) + ' OR 1=1')).toBe(false);
  });
});

describe('assertExpiry (BE-KEY-14)', () => {
  it('accepts tomorrow and one year', () => {
    expect(assertExpiry(at(1), NOW)).toEqual(at(1));
    expect(assertExpiry(at(365), NOW)).toEqual(at(365));
  });

  it.each([
    ['now', 0, 'past'],
    ['yesterday', -1, 'past'],
    ['over a year', 367, 'too_far'],
  ])('refuses %s', (_l, days, reason) => {
    expect(() => assertExpiry(at(days), NOW)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'API_KEY_EXPIRY_INVALID',
          details: { reason, maxDays: 365 },
        }),
      }),
    );
  });

  it('refuses an unparseable date', () => {
    expect(() => assertExpiry(new Date('nope'), NOW)).toThrow();
  });
});

describe('rotatedExpiry (BE-KEY-05)', () => {
  it('keeps the old lifetime, counted from now', () => {
    const next = rotatedExpiry({ createdAt: at(-80), expiresAt: at(10) }, NOW);
    expect(next).toEqual(at(90));
  });

  it('an expired lifetime still yields a future date', () => {
    const next = rotatedExpiry(
      { createdAt: at(-200), expiresAt: at(-100) },
      NOW,
    );
    expect(next.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it('defaults to 90 days without an expiry and caps at a year', () => {
    expect(rotatedExpiry({ createdAt: at(-5), expiresAt: null }, NOW)).toEqual(
      at(90),
    );
    expect(
      rotatedExpiry({ createdAt: at(-1000), expiresAt: at(1000) }, NOW),
    ).toEqual(at(365));
  });
});

describe('inactiveReasonOf (BE-KEY-02)', () => {
  const live = { isActive: true, inactiveReason: null, expiresAt: at(30) };

  it('null while the key works', () => {
    expect(inactiveReasonOf(live, ok, NOW)).toBeNull();
    expect(inactiveReasonOf({ ...live, expiresAt: null }, ok, NOW)).toBeNull();
  });

  it('stored reasons win', () => {
    expect(
      inactiveReasonOf(
        { ...live, isActive: false, inactiveReason: 'rotated' },
        ok,
        NOW,
      ),
    ).toBe('rotated');
    expect(
      inactiveReasonOf(
        { ...live, isActive: false, inactiveReason: null },
        ok,
        NOW,
      ),
    ).toBe('revoked');
  });

  it('then expiry, minter, business, plan', () => {
    expect(inactiveReasonOf({ ...live, expiresAt: at(-1) }, ok, NOW)).toBe(
      'expired',
    );
    expect(inactiveReasonOf(live, { ...ok, minterOk: false }, NOW)).toBe(
      'minter_removed',
    );
    expect(
      inactiveReasonOf(
        live,
        { ...ok, businessBlocked: true, hasPlan: false },
        NOW,
      ),
    ).toBe('business_status');
    expect(inactiveReasonOf(live, { ...ok, hasPlan: false }, NOW)).toBe('plan');
  });
});

describe('stillListed (D15)', () => {
  const row = { revokedAt: at(-10), updatedAt: at(-10), expiresAt: at(-10) };

  it('revoked, rotated and expired keys show for 90 days', () => {
    expect(stillListed(row, 'revoked', NOW)).toBe(true);
    expect(stillListed({ ...row, revokedAt: at(-91) }, 'rotated', NOW)).toBe(
      false,
    );
    expect(stillListed({ ...row, expiresAt: at(-91) }, 'expired', NOW)).toBe(
      false,
    );
  });

  it('a legacy revoked row without revokedAt uses its last update', () => {
    expect(
      stillListed(
        { ...row, revokedAt: null, updatedAt: at(-100) },
        'revoked',
        NOW,
      ),
    ).toBe(false);
  });

  it('working keys and the reversible reasons always show', () => {
    for (const reason of [
      null,
      'minter_removed',
      'plan',
      'business_status',
    ] as const) {
      expect(stillListed({ ...row, revokedAt: at(-500) }, reason, NOW)).toBe(
        true,
      );
    }
  });
});

describe('truncateIp (BE-KEY-12)', () => {
  it.each([
    ['203.0.113.77', '203.0.113.0/24'],
    ['::ffff:198.51.100.4', '198.51.100.0/24'],
    ['2001:db8:abcd:12::1', '2001:db8:abcd::/48'],
    ['2001:0db8:0000:0000:0000:0000:0000:0001', '2001:db8:0::/48'],
    ['fe80::1%eth0', 'fe80:0:0::/48'],
  ])('%s → %s', (ip, net) => {
    expect(truncateIp(ip)).toBe(net);
  });

  it.each([null, undefined, '', 'localhost', '999.1.1.1', '1:2:3'])(
    '%s → null',
    (ip) => {
      expect(truncateIp(ip)).toBeNull();
    },
  );
});
