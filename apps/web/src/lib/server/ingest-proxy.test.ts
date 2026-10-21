import { describe, expect, it, vi } from 'vitest';
import {
  forwardIngest,
  ingestRequestHeaders,
  ingestResponseHeaders,
  ingestTarget,
} from './ingest-proxy';
import { routeByHost, type HostRoutingConfig } from './host-routing';
import { ingestUpstream, validateEnv } from '$lib/env-schema';

const UPSTREAM = 'https://eu.i.posthog.com';

describe('ingestTarget: PostHog capture paths only (PostHog plan §1.8)', () => {
  it.each([
    ['/ingest/e/', 'POST', '/e/'],
    ['/ingest/e', 'POST', '/e'],
    ['/ingest/i/v0/e/', 'POST', '/i/v0/e/'],
    ['/ingest/batch/', 'POST', '/batch/'],
    ['/ingest/s/', 'POST', '/s/'],
    ['/ingest/flags/', 'POST', '/flags/'],
    ['/ingest/flags', 'GET', '/flags'],
  ])('%s %s → %s', (path, method, target) => {
    expect(ingestTarget(path, method)).toBe(target);
  });

  it.each([
    ['/ingest', 'POST'],
    ['/ingest/', 'POST'],
    ['/ingest/e/', 'GET'],
    ['/ingest/decide/', 'POST'],
    ['/ingest/api/projects/1/', 'POST'],
    ['/ingest/static/array.js', 'GET'],
    ['/ingest/../api/v1/x', 'POST'],
    ['/ingest/e%2f..%2fapi', 'POST'],
    ['/ingest/e/', 'PUT'],
    ['/apix/v1/e', 'POST'],
  ])('refuses %s %s', (path, method) => {
    expect(ingestTarget(path, method)).toBeNull();
  });
});

describe('ingest headers', () => {
  it('forwards an allowlist: no cookie, authorization or client address', () => {
    const out = ingestRequestHeaders(
      new Headers({
        'content-type': 'text/plain',
        'user-agent': 'UA',
        cookie: 'better-auth.session_token=secret',
        authorization: 'Bearer secret',
        'x-forwarded-for': '203.0.113.7',
        'x-real-ip': '203.0.113.7',
        forwarded: 'for=203.0.113.7',
        'cf-connecting-ip': '203.0.113.7',
        referer: 'https://app.example.in/restaurant/cafe/pos?t=TOKEN',
        'x-ocopus-device': 'd',
      }),
    );
    expect([...out.keys()].sort()).toEqual(['content-type', 'user-agent']);
  });

  it('strips Set-Cookie from the response and never lets it be cached', () => {
    const upstream = new Headers({ 'content-type': 'application/json' });
    upstream.append('set-cookie', 'ph=1; Domain=posthog.com');
    upstream.set('access-control-allow-origin', '*');
    const out = ingestResponseHeaders(upstream);
    expect(out.get('set-cookie')).toBeNull();
    expect(out.get('access-control-allow-origin')).toBeNull();
    expect(out.get('cache-control')).toBe('no-store');
    expect(out.get('content-type')).toBe('application/json');
  });
});

describe('forwardIngest', () => {
  const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) => {
    const url = new URL(`https://app.example.in${path}`);
    return {
      url,
      request: new Request(url, {
        method: 'POST',
        body,
        headers: { cookie: 'session=secret', 'content-type': 'text/plain', ...headers },
      }),
    };
  };

  it('streams the body to the upstream with the query and without cookies', async () => {
    const fetch = vi.fn(async (_url: URL, init: RequestInit) => {
      const text = await new Response(init.body).text();
      return new Response(JSON.stringify({ status: 1, got: text }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'x=1' },
      });
    });
    const { url, request } = post('/ingest/e/?ip=0&ver=1.438.13&compression=gzip-js', 'payload');
    const res = await forwardIngest(request, url, { upstream: UPSTREAM, fetch: fetch as never });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    const [target, init] = fetch.mock.calls[0]!;
    expect(String(target)).toBe(`${UPSTREAM}/e/?ip=0&ver=1.438.13&compression=gzip-js`);
    expect((init.headers as Headers).get('cookie')).toBeNull();
    expect(init.credentials).toBe('omit');
    expect(await res.json()).toMatchObject({ got: 'payload' });
  });

  it('refuses a declared body over 2 MB without calling upstream', async () => {
    const fetch = vi.fn();
    const { url, request } = post('/ingest/batch/', 'x', {
      'content-length': String(2 * 1024 * 1024 + 1),
    });
    const res = await forwardIngest(request, url, { upstream: UPSTREAM, fetch: fetch as never });
    expect(res.status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a streamed body over the cap', async () => {
    const fetch = vi.fn(async (_u: URL, init: RequestInit) => {
      await new Response(init.body).arrayBuffer();
      return new Response('ok');
    });
    const { url, request } = post('/ingest/batch/', 'x'.repeat(2_000));
    const res = await forwardIngest(request, url, {
      upstream: UPSTREAM,
      fetch: fetch as never,
      maxBytes: 1_000,
    });
    expect(res.status).toBe(413);
  });

  it('answers 504 when the upstream is slow and 502 when it fails', async () => {
    const slow = vi.fn(
      (_u: URL, init: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
        ),
    );
    const a = post('/ingest/e/', 'x');
    expect(
      (
        await forwardIngest(a.request, a.url, {
          upstream: UPSTREAM,
          fetch: slow as never,
          timeoutMs: 20,
        })
      ).status,
    ).toBe(504);
    const b = post('/ingest/e/', 'x');
    const down = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(
      (await forwardIngest(b.request, b.url, { upstream: UPSTREAM, fetch: down as never })).status,
    ).toBe(502);
  });

  it('404s anything off the allowlist', async () => {
    const { url, request } = post('/ingest/decide/', 'x');
    expect(
      (await forwardIngest(request, url, { upstream: UPSTREAM, fetch: vi.fn() as never })).status,
    ).toBe(404);
  });
});

describe('/ingest in routeByHost', () => {
  const base: HostRoutingConfig = {
    apiOrigin: 'http://api.internal:3000',
    marketingUrl: 'https://luna.example',
    guestOrigin: 'https://luna.menu',
    guestRedirect: false,
  };
  const event = (href: string) => ({
    url: new URL(href),
    request: new Request(href, { method: 'POST', body: 'x' }),
    route: { id: null },
    getClientAddress: () => '203.0.113.7',
  });

  it('forwards on the app, guest and single hosts when keyed', async () => {
    const fetch = vi.fn(async () => new Response('{}'));
    const config = { ...base, ingestUpstream: UPSTREAM, fetch: fetch as never };
    for (const [href, host] of [
      ['https://app.example.in/ingest/e/', 'app'],
      ['https://luna.menu/ingest/e/', 'guest'],
      ['http://localhost:5173/ingest/e/', 'single'],
    ] as const) {
      const res = await routeByHost(event(href), host, config);
      expect(res?.status).toBe(200);
    }
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('is a 404 without an upstream (no key, or POSTHOG_INGEST_PROXY=off)', async () => {
    const res = await routeByHost(event('http://localhost:5173/ingest/e/'), 'single', base);
    expect(res?.status).toBe(404);
  });
});

describe('PostHog env (env-schema)', () => {
  const dev = { production: false, dev: true };

  it('is off by default', () => {
    const env = validateEnv({}, dev);
    expect(env.publicEnv.PUBLIC_POSTHOG_KEY).toBe('');
    expect(env.publicEnv.PUBLIC_POSTHOG_HOST).toBe('');
    expect(env.serverEnv.POSTHOG_INGEST_UPSTREAM).toBe(UPSTREAM);
    expect(ingestUpstream(env.publicEnv, env.serverEnv)).toBeNull();
  });

  it('forwards /ingest once keyed, unless the proxy is off', () => {
    const on = validateEnv({ PUBLIC_POSTHOG_KEY: 'phc_abcdefghijkl' }, dev);
    expect(ingestUpstream(on.publicEnv, on.serverEnv)).toBe(UPSTREAM);
    const off = validateEnv(
      { PUBLIC_POSTHOG_KEY: 'phc_abcdefghijkl', POSTHOG_INGEST_PROXY: 'off' },
      dev,
    );
    expect(ingestUpstream(off.publicEnv, off.serverEnv)).toBeNull();
  });

  it('accepts an https host origin and trims a trailing slash', () => {
    const env = validateEnv({ PUBLIC_POSTHOG_HOST: 'https://eu.i.posthog.com/' }, dev);
    expect(env.publicEnv.PUBLIC_POSTHOG_HOST).toBe(UPSTREAM);
  });

  it.each([
    { PUBLIC_POSTHOG_KEY: 'not-a-key' },
    { PUBLIC_POSTHOG_HOST: 'http://eu.i.posthog.com' },
    { PUBLIC_POSTHOG_HOST: 'https://eu.i.posthog.com/ingest' },
    { POSTHOG_INGEST_UPSTREAM: 'http://eu.i.posthog.com' },
    { POSTHOG_INGEST_PROXY: 'yes' },
  ])('refuses %o', (raw) => {
    expect(() => validateEnv(raw, dev)).toThrow();
  });
});
