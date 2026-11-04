import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ImageFetchError,
  isPublicAddress,
  parseImageUrl,
  safeFetchImage,
  sniffFetchedImage,
} from './safe-image-fetch';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);
const AVIF = Buffer.concat([
  Buffer.from([0, 0, 0, 0x1c]),
  Buffer.from('ftypavif'),
  Buffer.alloc(32),
]);

/**
 * A local server stands in for the internet. Only "cdn.test" resolves to it
 * and only its address is allowed, so every other host in these tests is
 * a name that resolves to a private address, as an attacker's would.
 */
describe('safeFetchImage (RX-16 SSRF guard)', () => {
  let server: http.Server;
  let port = 0;
  const routes: Record<string, (res: http.ServerResponse) => void> = {
    '/ok.png': (res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(PNG);
    },
    '/ok.avif': (res) => {
      res.writeHead(200, { 'Content-Type': 'image/avif' });
      res.end(AVIF);
    },
    '/html': (res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html></html>');
    },
    '/lying.png': (res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end('<svg onload=alert(1)>');
    },
    '/big.png': (res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.write(PNG);
      res.end(Buffer.alloc(2048, 1));
    },
    '/big-declared.png': (res) => {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': String(50 * 1024 * 1024),
      });
      res.end(PNG);
    },
    '/to-private': (res) => {
      res.writeHead(302, { Location: 'http://internal.test/admin' });
      res.end();
    },
    '/to-ip': (res) => {
      res.writeHead(301, {
        Location: 'http://169.254.169.254/latest/meta-data/',
      });
      res.end();
    },
    '/loop': (res) => {
      res.writeHead(302, { Location: '/loop' });
      res.end();
    },
    '/hop': (res) => {
      res.writeHead(302, { Location: '/ok.png' });
      res.end();
    },
    '/slow': () => undefined,
    '/500': (res) => {
      res.writeHead(500);
      res.end();
    },
  };

  beforeAll(async () => {
    server = http.createServer((req, res) =>
      (routes[req.url ?? ''] ?? ((r) => (r.writeHead(404), r.end())))(res),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const DNS: Record<string, string[]> = {
    'cdn.test': ['127.0.0.1'],
    'internal.test': ['10.0.0.5'],
    'mixed.test': ['127.0.0.1', '192.168.1.1'],
  };
  let rebinding = 0;
  const opts = (over: Parameters<typeof safeFetchImage>[1] = {}) => ({
    resolve: (host: string) => {
      if (host === 'rebind.test') {
        // First answer public-looking, every later one private.
        return Promise.resolve(
          rebinding++ === 0 ? ['127.0.0.1'] : ['10.0.0.9'],
        );
      }
      return DNS[host]
        ? Promise.resolve(DNS[host])
        : Promise.reject(new Error('NXDOMAIN'));
    },
    allowAddress: (ip: string) => ip === '127.0.0.1',
    // The test server listens on a high port; production allows 80/443 only.
    allowPort: () => true,
    timeoutMs: 1_000,
    ...over,
  });
  const url = (path: string, host = 'cdn.test') =>
    `http://${host}:${port}${path}`;
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
      return 'ok';
    } catch (e) {
      return e instanceof ImageFetchError ? e.code : String(e);
    }
  };

  it('fetches an allowed PNG and AVIF, checking type and bytes', async () => {
    const png = await safeFetchImage(url('/ok.png'), opts());
    expect(png.type).toBe('image/png');
    expect(png.buffer.equals(PNG)).toBe(true);
    const avif = await safeFetchImage(url('/ok.avif'), opts());
    expect(avif.type).toBe('image/avif');
  });

  it('follows a redirect on an allowed host', async () => {
    const out = await safeFetchImage(url('/hop'), opts());
    expect(out.finalUrl).toBe(url('/ok.png'));
  });

  it('refuses private, loopback and link-local addresses, resolved or literal', async () => {
    expect(
      await code(safeFetchImage(url('/ok.png', 'internal.test'), opts())),
    ).toBe('blocked_address');
    expect(
      await code(
        safeFetchImage('http://127.0.0.1/ok.png', { resolve: opts().resolve }),
      ),
    ).toBe('blocked_address');
    expect(await code(safeFetchImage('http://[::1]/ok.png'))).toBe(
      'blocked_address',
    );
    expect(await code(safeFetchImage('http://169.254.169.254/'))).toBe(
      'blocked_address',
    );
    // One private answer among public ones is enough to refuse.
    expect(
      await code(safeFetchImage(url('/ok.png', 'mixed.test'), opts())),
    ).toBe('blocked_address');
  });

  it('DNS rebinding: the address checked is the address connected to', async () => {
    rebinding = 0;
    // The first resolution passes and the request goes to that address; a
    // redirect back to the same name resolves again and is refused.
    routes['/rebind'] = (res) => {
      res.writeHead(302, { Location: url('/ok.png', 'rebind.test') });
      res.end();
    };
    expect(
      await code(safeFetchImage(url('/rebind', 'rebind.test'), opts())),
    ).toBe('blocked_address');
  });

  it('refuses a redirect to a private name or address, and a redirect loop', async () => {
    expect(await code(safeFetchImage(url('/to-private'), opts()))).toBe(
      'blocked_address',
    );
    expect(await code(safeFetchImage(url('/to-ip'), opts()))).toBe(
      'blocked_address',
    );
    expect(await code(safeFetchImage(url('/loop'), opts()))).toBe(
      'too_many_redirects',
    );
  });

  it('refuses oversize bodies (declared or streamed) and the wrong type', async () => {
    expect(
      await code(safeFetchImage(url('/big.png'), opts({ maxBytes: 1024 }))),
    ).toBe('too_large');
    expect(await code(safeFetchImage(url('/big-declared.png'), opts()))).toBe(
      'too_large',
    );
    expect(await code(safeFetchImage(url('/html'), opts()))).toBe('wrong_type');
    expect(await code(safeFetchImage(url('/lying.png'), opts()))).toBe(
      'wrong_type',
    );
  });

  it('times out; 5xx and timeouts are retryable, blocks are not', async () => {
    const slow = safeFetchImage(url('/slow'), opts({ timeoutMs: 200 })).catch(
      (e: unknown) => e,
    );
    const e1 = (await slow) as ImageFetchError;
    expect(e1.code).toBe('timeout');
    expect(e1.retryable).toBe(true);
    const e2 = (await safeFetchImage(url('/500'), opts()).catch(
      (e: unknown) => e,
    )) as ImageFetchError;
    expect(e2).toMatchObject({ code: 'http_error', retryable: true });
    const e3 = (await safeFetchImage('http://10.1.2.3/x.png').catch(
      (e: unknown) => e,
    )) as ImageFetchError;
    expect(e3).toMatchObject({ code: 'blocked_address', retryable: false });
  });

  it('only http(s), no credentials, default ports', () => {
    expect(parseImageUrl('file:///etc/passwd')).toBeNull();
    expect(parseImageUrl('gopher://x.test/')).toBeNull();
    expect(parseImageUrl('http://user:pw@x.test/a.png')).toBeNull();
    expect(parseImageUrl('http://x.test:6379/')).toBeNull();
    expect(parseImageUrl('not a url')).toBeNull();
    expect(parseImageUrl('https://cdn.example.com/a b.png')).not.toBeNull();
  });

  it('isPublicAddress', () => {
    for (const ip of [
      '10.0.0.1',
      '172.16.5.4',
      '192.168.1.1',
      '127.0.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fe80::1',
      'fd00::1',
      '::ffff:10.0.0.1',
      '::ffff:a00:1',
      '224.0.0.1',
    ]) {
      expect([ip, isPublicAddress(ip)]).toEqual([ip, false]);
    }
    for (const ip of [
      '8.8.8.8',
      '104.16.1.1',
      '2606:4700::1111',
      '::ffff:8.8.8.8',
    ]) {
      expect([ip, isPublicAddress(ip)]).toEqual([ip, true]);
    }
    expect(sniffFetchedImage(Buffer.from('GIF89a'))).toBeNull();
  });
});
