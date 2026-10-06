import express from 'express';
import request from 'supertest';
import {
  resolveClientIp,
  resetLoopbackWarningForTests,
  clientIpHeaderMiddleware,
  CLIENT_IP_HEADER,
} from './client-ip.util';

describe('resolveClientIp', () => {
  beforeEach(() => resetLoopbackWarningForTests());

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
});

describe('CF-Connecting-IP', () => {
  afterEach(() => delete process.env.TRUST_CF_CONNECTING_IP);

  // Off by default: unless the origin only accepts Cloudflare traffic, the
  // header is client-controlled and would let anyone choose their own
  // rate-limit identity.
  it('is ignored unless TRUST_CF_CONNECTING_IP=true', () => {
    for (const value of [undefined, 'false', '1', 'yes']) {
      if (value === undefined) delete process.env.TRUST_CF_CONNECTING_IP;
      else process.env.TRUST_CF_CONNECTING_IP = value;
      expect(
        resolveClientIp({
          headers: { 'cf-connecting-ip': '6.6.6.6' },
          ip: '203.0.113.9',
        }),
      ).toBe('203.0.113.9');
    }
  });

  describe('when TRUST_CF_CONNECTING_IP=true', () => {
    beforeEach(() => (process.env.TRUST_CF_CONNECTING_IP = 'true'));

    it('prefers CF-Connecting-IP, which Cloudflare overwrites at the edge', () => {
      const ip = resolveClientIp({
        headers: { 'cf-connecting-ip': '203.0.113.9' },
        ip: '127.0.0.1',
        socket: { remoteAddress: '127.0.0.1' },
      });
      expect(ip).toBe('203.0.113.9');
    });

    it('takes the first entry when a header arrives repeated', () => {
      expect(
        resolveClientIp({
          headers: { 'cf-connecting-ip': ['203.0.113.9', '1.1.1.1'] },
        }),
      ).toBe('203.0.113.9');
    });
  });
});

interface IpEcho {
  header: string | null;
  ip: string;
}

describe('clientIpHeaderMiddleware + trust proxy = 1 (INF-05/06)', () => {
  // A real Express app with the production default: one trusted hop.
  const app = express();
  app.set('trust proxy', 1);
  app.use(clientIpHeaderMiddleware);
  app.get('/', (req, res) => {
    res.json({ header: req.headers[CLIENT_IP_HEADER] ?? null, ip: req.ip });
  });

  it('uses the address the single proxy appended, not what the client prepended', async () => {
    // Client sends a forged XFF; the proxy appends the real peer address.
    const res = await request(app)
      .get('/')
      .set('X-Forwarded-For', '6.6.6.6, 198.51.100.7');
    expect((res.body as IpEcho).ip).toBe('198.51.100.7');
    expect((res.body as IpEcho).header).toBe('198.51.100.7');
  });

  it('overwrites a client-supplied copy of the header', async () => {
    const res = await request(app)
      .get('/')
      .set(CLIENT_IP_HEADER, '6.6.6.6')
      .set('X-Forwarded-For', '198.51.100.7');
    expect((res.body as IpEcho).header).toBe('198.51.100.7');
  });

  it('removes the header when only loopback is known', async () => {
    const res = await request(app).get('/').set(CLIENT_IP_HEADER, '6.6.6.6');
    expect((res.body as IpEcho).header).toBeNull();
  });
});
