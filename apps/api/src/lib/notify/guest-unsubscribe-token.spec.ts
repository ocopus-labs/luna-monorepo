import { createHmac, hkdfSync } from 'crypto';
import {
  signGuestUnsubscribeToken,
  verifyGuestUnsubscribeToken,
} from './guest-unsubscribe-token';

/**
 * CX10 one-click unsubscribe tokens: they round-trip, and a tampered body or
 * MAC, another version, an unknown type or a token signed under another key
 * all verify to null.
 */

const ENV_KEYS = [
  'UNSUBSCRIBE_TOKEN_KEY',
  'BLIND_INDEX_KEY',
  'NODE_ENV',
] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});
beforeEach(() => {
  process.env.UNSUBSCRIBE_TOKEN_KEY = 'unsubscribe-test-key-0123456789';
  delete process.env.BLIND_INDEX_KEY;
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

describe('guest unsubscribe token', () => {
  it('round-trips', () => {
    const t = signGuestUnsubscribeToken({
      endCustomerId: 'ec-123',
      type: 'reviewReplies',
    });
    expect(t.startsWith('g1.')).toBe(true);
    expect(verifyGuestUnsubscribeToken(t)).toEqual({
      endCustomerId: 'ec-123',
      type: 'reviewReplies',
    });
  });

  it('names no contact detail', () => {
    const t = signGuestUnsubscribeToken({
      endCustomerId: 'ec-123',
      type: 'reviewReplies',
    });
    expect(Buffer.from(t.split('.')[1], 'base64url').toString('utf8')).toBe(
      'ec-123.reviewReplies',
    );
  });

  it('a tampered body (another account) fails', () => {
    const t = signGuestUnsubscribeToken({
      endCustomerId: 'ec-123',
      type: 'reviewReplies',
    });
    const [v, , mac] = t.split('.');
    expect(
      verifyGuestUnsubscribeToken(`${v}.${b64('ec-999.reviewReplies')}.${mac}`),
    ).toBeNull();
  });

  it('a tampered MAC fails', () => {
    const t = signGuestUnsubscribeToken({
      endCustomerId: 'ec-123',
      type: 'reviewReplies',
    });
    const flipped = t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A');
    expect(verifyGuestUnsubscribeToken(flipped)).toBeNull();
  });

  it('another version fails (even with an otherwise valid body and MAC)', () => {
    const t = signGuestUnsubscribeToken({
      endCustomerId: 'ec-123',
      type: 'reviewReplies',
    });
    expect(verifyGuestUnsubscribeToken(t.replace(/^g1\./, 'v1.'))).toBeNull();
    expect(verifyGuestUnsubscribeToken(t.replace(/^g1\./, 'g2.'))).toBeNull();
  });

  it('a correctly signed but unknown type fails', () => {
    // sign by hand with the real key derivation, so only the type is wrong
    const key = Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(process.env.UNSUBSCRIBE_TOKEN_KEY ?? '', 'utf8'),
        Buffer.alloc(0),
        'guest-unsubscribe-v1',
        32,
      ),
    );
    const body = b64('ec-123.offers');
    const mac = createHmac('sha256', key)
      .update(`g1.${body}`)
      .digest('base64url');
    expect(verifyGuestUnsubscribeToken(`g1.${body}.${mac}`)).toBeNull();
    // sanity: the same hand-signing with a real type verifies
    const okBody = b64('ec-123.reviewReplies');
    const okMac = createHmac('sha256', key)
      .update(`g1.${okBody}`)
      .digest('base64url');
    expect(verifyGuestUnsubscribeToken(`g1.${okBody}.${okMac}`)).toEqual({
      endCustomerId: 'ec-123',
      type: 'reviewReplies',
    });
  });

  it('a token signed under another key fails', () => {
    const t = signGuestUnsubscribeToken({
      endCustomerId: 'ec-123',
      type: 'reviewReplies',
    });
    process.env.UNSUBSCRIBE_TOKEN_KEY = 'a-completely-different-key-xyz';
    expect(verifyGuestUnsubscribeToken(t)).toBeNull();
  });

  it.each([
    null,
    42,
    '',
    'g1',
    'g1.a',
    'g1.a.b.c',
    'g1.@@.##',
    'x'.repeat(301),
  ])('garbage %p → null', (t) => {
    expect(verifyGuestUnsubscribeToken(t)).toBeNull();
  });

  it('production without a key refuses to sign', () => {
    delete process.env.UNSUBSCRIBE_TOKEN_KEY;
    delete process.env.BLIND_INDEX_KEY;
    process.env.NODE_ENV = 'production';
    expect(() =>
      signGuestUnsubscribeToken({
        endCustomerId: 'ec-1',
        type: 'reviewReplies',
      }),
    ).toThrow(/UNSUBSCRIBE_TOKEN_KEY/);
  });
});
