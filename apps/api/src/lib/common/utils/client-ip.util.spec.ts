import { Logger } from '@nestjs/common';
import express from 'express';
import request from 'supertest';
import {
  resolveClientIp,
  resetLoopbackWarningForTests,
  clientIpHeaderMiddleware,
  ignoredForwardedClient,
  CLIENT_IP_HEADER,
  resolveSocketClientIp,
  setSocketTrustProxy,
  type TrustProxyFn,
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

describe('loopback misconfiguration warning (bench bug #10)', () => {
  let warn: jest.SpyInstance<void, [message: unknown, ...rest: unknown[]]>;

  beforeEach(() => {
    resetLoopbackWarningForTests();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    delete process.env.TRUST_CF_CONNECTING_IP;
  });

  it('stays quiet for a direct loopback request with no forwarding header (health probe, local curl)', () => {
    expect(resolveClientIp({ ip: '127.0.0.1', headers: {} })).toBeNull();
    expect(
      resolveClientIp({ headers: {}, socket: { remoteAddress: '::1' } }),
    ).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('stays quiet when the nearest proxy itself reports a loopback client', () => {
    // A client-prepended left-most entry says nothing about our config.
    expect(
      resolveClientIp({
        ip: '127.0.0.1',
        headers: { 'x-forwarded-for': '6.6.6.6, 127.0.0.1' },
      }),
    ).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns once when a proxy forwarded a real address that trust proxy ignored', () => {
    const req = {
      ip: '127.0.0.1',
      headers: { 'x-forwarded-for': '203.0.113.9' },
    };
    expect(resolveClientIp(req)).toBeNull();
    expect(resolveClientIp(req)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('X-Forwarded-For');
    expect(warn.mock.calls[0][0]).toContain('TRUST_PROXY');
  });

  it('warns about an untrusted CF-Connecting-IP and names TRUST_CF_CONNECTING_IP', () => {
    resolveClientIp({
      ip: '127.0.0.1',
      headers: { 'cf-connecting-ip': '203.0.113.9' },
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('TRUST_CF_CONNECTING_IP');
  });

  it('a direct probe first does not use up the one-time warning', () => {
    resolveClientIp({ ip: '127.0.0.1', headers: {} });
    resolveClientIp({
      ip: '127.0.0.1',
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('never warns when the address resolved, i.e. trust proxy did its job', () => {
    expect(
      resolveClientIp({
        ip: '203.0.113.9',
        headers: { 'x-forwarded-for': '203.0.113.9' },
      }),
    ).toBe('203.0.113.9');
    expect(warn).not.toHaveBeenCalled();
  });

  describe('ignoredForwardedClient', () => {
    it('reads the right-most X-Forwarded-For entry (the nearest proxy)', () => {
      expect(
        ignoredForwardedClient({
          headers: { 'x-forwarded-for': '127.0.0.1, ::ffff:198.51.100.7' },
        }),
      ).toEqual({ header: 'X-Forwarded-For', address: '198.51.100.7' });
    });

    it('returns undefined without forwarding evidence', () => {
      expect(ignoredForwardedClient({ headers: {} })).toBeUndefined();
      expect(
        ignoredForwardedClient({ headers: { 'x-forwarded-for': ' , ' } }),
      ).toBeUndefined();
    });
  });

  describe('end to end with Express', () => {
    function appWith(trustProxy: number | boolean) {
      const app = express();
      app.set('trust proxy', trustProxy);
      app.use(clientIpHeaderMiddleware);
      app.get('/', (_req, res) => {
        res.json({});
      });
      return app;
    }

    it('TRUST_PROXY=1: a loopback probe, then proxied traffic, logs nothing', async () => {
      const app = appWith(1);
      await request(app).get('/');
      await request(app).get('/').set('X-Forwarded-For', '203.0.113.9');
      expect(warn).not.toHaveBeenCalled();
    });

    it('trust proxy off: proxied traffic from loopback logs the warning', async () => {
      const app = appWith(false);
      await request(app).get('/').set('X-Forwarded-For', '203.0.113.9');
      expect(warn).toHaveBeenCalledTimes(1);
    });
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

/**
 * A Socket.IO handshake never reaches Express, so it has no `req.ip`. The
 * socket path must still land on the same address an HTTP request from the
 * same client would — it keys the WebSocket throttle.
 */
describe('resolveSocketClientIp', () => {
  const trustFnFor = (setting: unknown): TrustProxyFn => {
    const app = express();
    app.set('trust proxy', setting);
    return app.get('trust proxy fn') as TrustProxyFn;
  };

  beforeEach(() => resetLoopbackWarningForTests());
  afterEach(() => {
    setSocketTrustProxy(undefined);
    delete process.env.TRUST_CF_CONNECTING_IP;
  });

  it('uses the peer address and ignores X-Forwarded-For until a trust predicate is registered', () => {
    expect(
      resolveSocketClientIp({
        address: '::ffff:198.51.100.7',
        headers: { 'x-forwarded-for': '6.6.6.6' },
      }),
    ).toBe('198.51.100.7');
  });

  it('is null for a loopback peer with no trust boundary, never a shared placeholder', () => {
    expect(
      resolveSocketClientIp({
        address: '127.0.0.1',
        headers: { 'x-forwarded-for': '6.6.6.6' },
      }),
    ).toBeNull();
    expect(resolveSocketClientIp({ headers: {} })).toBeNull();
    expect(resolveSocketClientIp(undefined)).toBeNull();
  });

  it('honours CF-Connecting-IP only when TRUST_CF_CONNECTING_IP=true', () => {
    const handshake = {
      address: '127.0.0.1',
      headers: { 'cf-connecting-ip': '203.0.113.9' },
    };
    expect(resolveSocketClientIp(handshake)).toBeNull();
    process.env.TRUST_CF_CONNECTING_IP = 'true';
    expect(resolveSocketClientIp(handshake)).toBe('203.0.113.9');
  });

  /**
   * Parity with Express: for each TRUST_PROXY shape, the socket resolver and
   * `req.ip` (behind the same `trust proxy` setting) agree on the client.
   */
  describe.each<[string, unknown]>([
    ['a hop count', 1],
    ['two hops', 2],
    ['loopback', 'loopback'],
    ['true', true],
    ['false', false],
    ['a CIDR list', '127.0.0.1/8, 10.0.0.0/8'],
  ])('with trust proxy = %s', (_label, setting) => {
    let app: express.Express;

    beforeEach(() => {
      app = express();
      app.set('trust proxy', setting);
      app.get('/', (req, res) => {
        res.json({ ip: req.ip ?? null });
      });
      setSocketTrustProxy(trustFnFor(setting));
    });

    it.each([
      ['198.51.100.7'],
      ['6.6.6.6, 198.51.100.7'],
      ['6.6.6.6, 10.1.2.3, 198.51.100.7'],
    ])('X-Forwarded-For: %s', async (xff) => {
      const res = await request(app).get('/').set('X-Forwarded-For', xff);
      const expressIp = (res.body as { ip: string | null }).ip;
      // supertest connects over loopback, like the handshake below.
      const viaSocket = resolveSocketClientIp({
        address: '::ffff:127.0.0.1',
        headers: { 'x-forwarded-for': xff },
      });
      expect(viaSocket).toBe(resolveClientIp({ ip: expressIp ?? undefined }));
    });
  });
});
