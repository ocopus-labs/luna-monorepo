import {
  compileTrustProxy,
  resolveHttpPlatform,
  resolveTrustProxy,
} from './http-platform';

describe('resolveHttpPlatform', () => {
  it('defaults to express', () => {
    expect(resolveHttpPlatform(undefined)).toBe('express');
    expect(resolveHttpPlatform('')).toBe('express');
    expect(resolveHttpPlatform(' Express ')).toBe('express');
  });

  it('accepts fastify', () => {
    expect(resolveHttpPlatform('fastify')).toBe('fastify');
    expect(resolveHttpPlatform('FASTIFY')).toBe('fastify');
  });

  it('refuses anything else instead of silently falling back', () => {
    expect(() => resolveHttpPlatform('bun')).toThrow(/HTTP_PLATFORM/);
  });
});

describe('resolveTrustProxy', () => {
  it('defaults to one hop in production and loopback elsewhere', () => {
    expect(resolveTrustProxy(undefined, 'production')).toBe(1);
    expect(resolveTrustProxy(undefined, 'development')).toBe('loopback');
  });

  it('parses booleans, hop counts and address lists', () => {
    expect(resolveTrustProxy('true', 'production')).toBe(true);
    expect(resolveTrustProxy('false', 'production')).toBe(false);
    expect(resolveTrustProxy('2', 'production')).toBe(2);
    expect(resolveTrustProxy('10.0.0.0/8, loopback', 'production')).toBe(
      '10.0.0.0/8, loopback',
    );
  });
});

describe('compileTrustProxy', () => {
  // Express's compileTrust semantics: hop index 0 is the socket peer.
  it('trusts exactly N hops for a hop count (Fastify alone would trust none)', () => {
    const trust = compileTrustProxy(1);
    expect(trust('127.0.0.1', 0)).toBe(true);
    expect(trust('203.0.113.9', 1)).toBe(false);
  });

  it('trusts all or nothing for booleans', () => {
    expect(compileTrustProxy(true)('1.2.3.4', 5)).toBe(true);
    expect(compileTrustProxy(false)('127.0.0.1', 0)).toBe(false);
  });

  it('compiles presets and CIDR lists like proxy-addr', () => {
    const trust = compileTrustProxy('loopback, 10.0.0.0/8');
    expect(trust('127.0.0.1', 0)).toBe(true);
    expect(trust('10.1.2.3', 0)).toBe(true);
    expect(trust('203.0.113.9', 0)).toBe(false);
  });
});
