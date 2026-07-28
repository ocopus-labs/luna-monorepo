import {
  resolveClientIp,
  resetLoopbackWarningForTests,
} from './client-ip.util';

describe('resolveClientIp', () => {
  beforeEach(() => resetLoopbackWarningForTests());

  it('prefers CF-Connecting-IP, which Cloudflare overwrites at the edge', () => {
    const ip = resolveClientIp({
      headers: { 'cf-connecting-ip': '203.0.113.9' },
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
    });
    expect(ip).toBe('203.0.113.9');
  });

  it('ignores X-Forwarded-For, which is client-controlled without a trust boundary', () => {
    const ip = resolveClientIp({
      headers: { 'x-forwarded-for': '1.2.3.4' },
      socket: { remoteAddress: '198.51.100.7' },
    });
    expect(ip).toBe('198.51.100.7');
  });

  it('falls back to req.ip, which Express derives once trust proxy is set', () => {
    expect(resolveClientIp({ ip: '198.51.100.7', headers: {} })).toBe(
      '198.51.100.7',
    );
  });

  it('normalizes IPv6-mapped IPv4 so both forms share a rate-limit key', () => {
    expect(resolveClientIp({ ip: '::ffff:203.0.113.9', headers: {} })).toBe(
      '203.0.113.9',
    );
  });

  it('returns null for loopback rather than bucketing every customer together', () => {
    expect(resolveClientIp({ ip: '127.0.0.1', headers: {} })).toBeNull();
    expect(resolveClientIp({ ip: '::1', headers: {} })).toBeNull();
    expect(
      resolveClientIp({
        headers: {},
        socket: { remoteAddress: '::ffff:127.0.0.1' },
      }),
    ).toBeNull();
  });

  it('returns null when no address is available at all', () => {
    expect(resolveClientIp({ headers: {} })).toBeNull();
  });

  it('takes the first entry when a header arrives repeated', () => {
    expect(
      resolveClientIp({
        headers: { 'cf-connecting-ip': ['203.0.113.9', '1.1.1.1'] },
      }),
    ).toBe('203.0.113.9');
  });
});
