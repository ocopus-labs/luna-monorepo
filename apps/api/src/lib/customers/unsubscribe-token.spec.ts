/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-explicit-any -- hand-built Prisma mocks are untyped */
import {
  hashClientIp,
  signUnsubscribeToken,
  userAgentFamily,
  verifyUnsubscribeToken,
} from './unsubscribe-token';

/** Stateless HMAC unsubscribe tokens (customers-brief D3, §6.7). */
const R = '6f1c2a10-0000-4000-8000-000000000001';
const C = '6f1c2a10-0000-4000-8000-000000000002';
const K = '6f1c2a10-0000-4000-8000-000000000003';

describe('unsubscribe token', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.UNSUBSCRIBE_TOKEN_KEY = 'test-unsubscribe-key-0123456789';
  });
  afterAll(() => {
    process.env = saved;
  });

  it('round-trips business, customer, channel and campaign', () => {
    const t = signUnsubscribeToken({
      restaurantId: R,
      customerId: C,
      channel: 'email',
      campaignId: K,
    });
    expect(t.startsWith('v1.')).toBe(true);
    expect(verifyUnsubscribeToken(t)).toEqual({
      restaurantId: R,
      customerId: C,
      channel: 'email',
      campaignId: K,
    });
  });

  it('carries no contact detail', () => {
    const t = signUnsubscribeToken({
      restaurantId: R,
      customerId: C,
      channel: 'email',
      campaignId: null,
    });
    const decoded = Buffer.from(t.split('.')[1], 'base64url').toString('utf8');
    expect(decoded).toBe(`${R}.${C}.email.-`);
    expect(verifyUnsubscribeToken(t)?.campaignId).toBeNull();
  });

  it('refuses a tampered payload, a tampered signature, another version, junk', () => {
    const t = signUnsubscribeToken({
      restaurantId: R,
      customerId: C,
      channel: 'email',
      campaignId: K,
    });
    const [v, body, mac] = t.split('.');
    const otherBody = Buffer.from(`${R}.${K}.email.-`, 'utf8').toString(
      'base64url',
    );
    expect(verifyUnsubscribeToken(`${v}.${otherBody}.${mac}`)).toBeNull();
    expect(
      verifyUnsubscribeToken(`${v}.${body}.${mac.slice(0, -2)}AA`),
    ).toBeNull();
    expect(verifyUnsubscribeToken(`v2.${body}.${mac}`)).toBeNull();
    expect(verifyUnsubscribeToken('nope')).toBeNull();
    expect(verifyUnsubscribeToken('')).toBeNull();
  });

  it('a token signed with another key does not verify', () => {
    const t = signUnsubscribeToken({
      restaurantId: R,
      customerId: C,
      channel: 'email',
      campaignId: K,
    });
    process.env.UNSUBSCRIBE_TOKEN_KEY = 'a-different-key-0123456789abcdef';
    expect(verifyUnsubscribeToken(t)).toBeNull();
  });

  it('falls back to an HKDF subkey of BLIND_INDEX_KEY', () => {
    delete process.env.UNSUBSCRIBE_TOKEN_KEY;
    process.env.BLIND_INDEX_KEY = 'blind-index-key-for-tests-0123456789';
    const t = signUnsubscribeToken({
      restaurantId: R,
      customerId: C,
      channel: 'email',
      campaignId: K,
    });
    expect(verifyUnsubscribeToken(t)?.customerId).toBe(C);
  });

  it('production refuses to sign without a key', () => {
    delete process.env.UNSUBSCRIBE_TOKEN_KEY;
    delete process.env.BLIND_INDEX_KEY;
    process.env.NODE_ENV = 'production';
    expect(() =>
      signUnsubscribeToken({
        restaurantId: R,
        customerId: C,
        channel: 'email',
        campaignId: K,
      }),
    ).toThrow();
    process.env.NODE_ENV = 'test';
  });

  it('stores no IP hash when only the public dev key exists', () => {
    delete process.env.UNSUBSCRIBE_TOKEN_KEY;
    delete process.env.BLIND_INDEX_KEY;
    expect(hashClientIp('203.0.113.9')).toBeNull();
  });

  it('hashes the client IP (never stores it) and keeps only a browser family', () => {
    const h = hashClientIp('203.0.113.9');
    expect(h).toMatch(/^[0-9a-f]{32}$/);
    expect(h).not.toContain('203');
    expect(hashClientIp(null)).toBeNull();
    expect(userAgentFamily('Mozilla/5.0 … Chrome/130.0 Safari/537.36')).toBe(
      'chrome',
    );
    expect(userAgentFamily(undefined)).toBeNull();
  });
});
