/* eslint-disable no-restricted-syntax -- these tests pin which API paths the guest host forwards; nothing here calls the API */
import { describe, expect, it, vi } from 'vitest';
import {
  forwardGuestApi,
  guestApiAllowed,
  guestCookieHeader,
  guestForwardHeaders,
  guestResponseHeaders,
  hostOnlyCookie,
} from './guest-proxy';
import { routeByHost, type HostRoutingConfig } from './host-routing';

describe('guestApiAllowed: the guest host forwards the guest API only (PR D1)', () => {
  it.each([
    '/api/customer-auth/get-session',
    '/api/customer-auth/sign-in/social',
    '/api/customer-auth/callback/google',
    '/api/v1/customer-auth/me',
    '/api/v1/customer-auth/me/addresses/abc',
    '/api/v1/order-online/cafe-one/menu',
    '/api/v1/order-online/cafe-one/checkout',
    '/api/v1/public/order/cafe-one/place',
    '/api/v1/public/order/track/tok',
    '/api/v1/public/qr/K7Q2M9XD',
    '/api/v1/public/business/cafe-one/privacy',
    // CX1: the business home, browse menu, dish page and tracker aliases.
    '/api/v1/public/business/cafe-one/home',
    '/api/v1/public/business/cafe-one/menu',
    '/api/v1/public/business/cafe-one/item/item-42',
    '/api/v1/public/delivery/track/tok',
    '/api/v1/public/waitlist/tok',
    '/api/v1/privacy/requests',
    '/api/v1/privacy/requests/abc/verify',
    '/api/v1/maintenance',
  ])('forwards %s', (path) => {
    expect(guestApiAllowed(path)).toBe(true);
  });

  it.each([
    '/api',
    '/api/auth/get-session',
    '/api/auth/sign-in/email',
    '/api/v1/business/b-1/orders',
    '/api/v1/account/dashboard',
    '/api/v1/admin/businesses',
    '/api/v1/users/me/export',
    '/api/v1/privacy/requestsX',
    '/api/v1/maintenance/admin',
    // The legacy tracker paths stay off the guest host (CX1 aliases replace them).
    '/api/v1/delivery/track/tok',
    '/api/v1/waitlist/track/tok',
    '/api/v1/public/../business/b-1/orders',
    '/api/v1/public/%2e%2e/business/b-1',
    '/api/v1/public/x%2F..%2Fbusiness',
    '/api/v1/order-online/..',
    '/api/customer-auth/..\\auth',
    '/webhook/razorpay',
  ])('refuses %s', (path) => {
    expect(guestApiAllowed(path)).toBe(false);
  });
});

describe('cookies on the guest host', () => {
  it('forwards only the customer cookies and the QR device id', () => {
    expect(
      guestCookieHeader(
        'session_token=staff; customer.session_token=c1; __Secure-customer.session_data=d; qr_did=dev; ocopus-launch=x; __Secure-better-auth.session_token=s',
      ),
    ).toBe('customer.session_token=c1; __Secure-customer.session_data=d; qr_did=dev');
    expect(guestCookieHeader('session_token=staff')).toBeNull();
    expect(guestCookieHeader(null)).toBeNull();
  });

  it('makes every Set-Cookie host-only (no Domain attribute)', () => {
    expect(
      hostOnlyCookie(
        'customer.session_token=abc; Path=/; Domain=.example.in; HttpOnly; Secure; SameSite=Lax',
      ),
    ).toBe('customer.session_token=abc; Path=/; HttpOnly; Secure; SameSite=Lax');
    expect(hostOnlyCookie('a=b; domain=example.in')).toBe('a=b');
    expect(hostOnlyCookie('a=b; Path=/')).toBe('a=b; Path=/');
  });

  it('response headers: cookies host-only, stale encoding and CORS dropped', () => {
    const upstream = new Headers();
    upstream.append('set-cookie', 'customer.session_token=a; Domain=.x.in; Path=/; HttpOnly');
    upstream.append('set-cookie', 'customer.session_data=b; Domain=.x.in; Path=/');
    upstream.set('content-encoding', 'br');
    upstream.set('content-length', '10');
    upstream.set('access-control-allow-origin', 'https://app.x.in');
    upstream.set('access-control-allow-credentials', 'true');
    upstream.set('content-type', 'application/json');
    upstream.set('retry-after', '3');
    const out = guestResponseHeaders(upstream);
    expect(out.getSetCookie()).toEqual([
      'customer.session_token=a; Path=/; HttpOnly',
      'customer.session_data=b; Path=/',
    ]);
    expect(out.get('content-encoding')).toBeNull();
    expect(out.get('content-length')).toBeNull();
    expect(out.get('access-control-allow-origin')).toBeNull();
    expect(out.get('content-type')).toBe('application/json');
    expect(out.get('retry-after')).toBe('3');
  });
});

describe('guest responses: defence in depth', () => {
  it('passes only guest cookies back, and defaults to no shared caching', () => {
    const upstream = new Headers();
    upstream.append('set-cookie', 'session_token=staff; Domain=.x.in; Path=/');
    upstream.append('set-cookie', 'customer.session_token=c; Domain=.x.in; Path=/');
    upstream.append('set-cookie', 'qr_did=d; Path=/');
    const out = guestResponseHeaders(upstream);
    expect(out.getSetCookie()).toEqual(['customer.session_token=c; Path=/', 'qr_did=d; Path=/']);
    expect(out.get('cache-control')).toBe('private, no-store');
    const cached = new Headers({ 'cache-control': 'public, max-age=300' });
    expect(guestResponseHeaders(cached).get('cache-control')).toBe('public, max-age=300');
  });

  it('never forwards the Referer (a table menu URL carries its QR token)', () => {
    const req = new Request('https://luna.menu/api/v1/public/order/x/quote', {
      headers: { referer: 'https://luna.menu/x/T1?t=secret-token' },
    });
    const h = guestForwardHeaders(req, {
      clientAddress: null,
      protocol: 'https:',
      host: 'luna.menu',
    });
    expect(h.get('referer')).toBeNull();
  });

  it('answers a JSON 502 when the API is unreachable', async () => {
    const url = new URL('https://luna.menu/api/v1/maintenance');
    const res = await forwardGuestApi(new Request(url), url, {
      apiOrigin: 'http://api.internal:3000',
      clientAddress: null,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });
    expect(res.status).toBe(502);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.json()).toMatchObject({ statusCode: 502 });
  });
});

describe('guestForwardHeaders: the guest address reaches the API, nothing else does', () => {
  it('sets x-forwarded-for to this server’s view of the client and drops every client claim', () => {
    const req = new Request('https://luna.menu/api/v1/public/order/x/place', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://luna.menu',
        'x-device-id': 'dev-1',
        'x-forwarded-for': '6.6.6.6',
        'x-real-ip': '6.6.6.6',
        'cf-connecting-ip': '6.6.6.6',
        forwarded: 'for=6.6.6.6',
        'x-resolved-client-ip': '6.6.6.6',
        'true-client-ip': '6.6.6.6',
        authorization: 'Bearer staff-token',
        'x-ocopus-device-sig': 'sig',
        'x-ocopus-device-id': 'd',
        cookie: 'session_token=staff; customer.session_token=c',
      },
    });
    const h = guestForwardHeaders(req, {
      clientAddress: '203.0.113.7',
      protocol: 'https:',
      host: 'luna.menu',
    });
    expect(h.get('x-forwarded-for')).toBe('203.0.113.7');
    for (const name of [
      'x-real-ip',
      'cf-connecting-ip',
      'forwarded',
      'x-resolved-client-ip',
      'true-client-ip',
      'authorization',
      'x-ocopus-device-sig',
      'x-ocopus-device-id',
      'host',
    ]) {
      expect(h.get(name)).toBeNull();
    }
    expect(h.get('cookie')).toBe('customer.session_token=c');
    expect(h.get('origin')).toBe('https://luna.menu');
    expect(h.get('x-device-id')).toBe('dev-1');
    expect(h.get('content-type')).toBe('application/json');
    expect(h.get('x-forwarded-proto')).toBe('https');
    expect(h.get('x-forwarded-host')).toBe('luna.menu');
  });

  it('without a known client address no x-forwarded-for is sent (never the client’s own)', () => {
    const req = new Request('https://luna.menu/api/v1/maintenance', {
      headers: { 'x-forwarded-for': '6.6.6.6' },
    });
    const h = guestForwardHeaders(req, {
      clientAddress: null,
      protocol: 'https:',
      host: 'luna.menu',
    });
    expect(h.get('x-forwarded-for')).toBeNull();
  });
});

describe('forwardGuestApi', () => {
  it('sends method, path, query and body to the API and passes redirects back unfollowed', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        'http://api.internal:3000/api/customer-auth/callback/google?code=1',
      );
      expect(init?.redirect).toBe('manual');
      expect(init?.method).toBe('GET');
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://luna.menu/cafe-one',
          'set-cookie': 'customer.session_token=z; Domain=.x.in; Path=/',
        },
      });
    });
    const url = new URL('https://luna.menu/api/customer-auth/callback/google?code=1');
    const res = await forwardGuestApi(new Request(url), url, {
      apiOrigin: 'http://api.internal:3000',
      clientAddress: '203.0.113.7',
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://luna.menu/cafe-one');
    expect(res.headers.getSetCookie()).toEqual(['customer.session_token=z; Path=/']);
  });
});

describe('routeByHost (hooks.server handle)', () => {
  const config: HostRoutingConfig = {
    apiOrigin: 'http://api.internal:3000',
    marketingUrl: 'https://luna.example',
    guestOrigin: 'https://luna.menu',
    guestRedirect: false,
  };
  const event = (href: string, routeId: string | null, method = 'GET') => ({
    url: new URL(href),
    request: new Request(href, { method }),
    route: { id: routeId },
    getClientAddress: () => '203.0.113.7',
  });

  it('single origin: never intervenes', async () => {
    for (const [href, id] of [
      ['http://localhost:5173/login', '/(auth)/login'],
      ['http://localhost:5173/order/x/1', '/(store)/order/[slug]/[table]'],
      ['http://localhost:5173/api/auth/get-session', null],
    ] as const) {
      expect(await routeByHost(event(href, id), 'single', config)).toBeNull();
    }
  });

  it('guest host: staff routes and the staff API are 404s', async () => {
    for (const [href, id] of [
      ['https://luna.menu/login', '/(auth)/login'],
      ['https://luna.menu/dashboard', '/(protected)/dashboard'],
      ['https://luna.menu/restaurant/cafe-one/pos', '/(protected)/[business]/[slug]/pos'],
      ['https://luna.menu/display/cafe-one', '/(public)/display/[slug]'],
      ['https://luna.menu/nothing/here/at/all', null],
    ] as const) {
      const res = await routeByHost(event(href, id), 'guest', config);
      expect(res?.status).toBe(404);
    }
    const api = await routeByHost(
      event('https://luna.menu/api/auth/get-session', null),
      'guest',
      config,
    );
    expect(api?.status).toBe(404);
  });

  it('guest host: guest pages render, / is the hub, the guest API is forwarded', async () => {
    for (const [href, id] of [
      ['https://luna.menu/cafe-one/T1?t=x', '/(store)/order/[slug]/[table]'],
      ['https://luna.menu/t/K7Q2M9XD', '/(store)/t/[code]'],
      ['https://luna.menu/order/cafe-one/T1', '/(store)/order/[slug]/[table]'],
      ['https://luna.menu/maintenance', '/(public)/maintenance'],
      // CX3: the hub, the account, the waitlist tracker and the guest manifest.
      ['https://luna.menu/', '/(store)/hub'],
      ['https://luna.menu/account/orders', '/(store)/account/orders'],
      ['https://luna.menu/w/WaitTok123', '/(public)/waitlist/track/[token]'],
      ['https://luna.menu/manifest.webmanifest', '/manifest.webmanifest'],
    ] as const) {
      expect(await routeByHost(event(href, id), 'guest', config)).toBeNull();
    }
    // `/` no longer leaves for the marketing site.
    const root = await routeByHost(event('https://luna.menu/', '/(store)/hub'), 'guest', config);
    expect(root).toBeNull();

    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    const res = await routeByHost(
      event('https://luna.menu/api/v1/public/qr/K7Q2M9XD', null),
      'guest',
      { ...config, fetch: fetchMock as unknown as typeof fetch },
    );
    expect(res?.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('app host: guest pages stay until GUEST_REDIRECT=on, then 301 to the short path', async () => {
    const page = event(
      'https://app.luna.com/order/cafe-one/T1?t=tok',
      '/(store)/order/[slug]/[table]',
    );
    expect(await routeByHost(page, 'app', config)).toBeNull();
    const on = { ...config, guestRedirect: true };
    const res = await routeByHost(page, 'app', on);
    expect(res?.status).toBe(301);
    expect(res?.headers.get('location')).toBe('https://luna.menu/cafe-one/T1?t=tok');
    const short = await routeByHost(
      event('https://app.luna.com/t/K7Q2M9XD', '/(store)/t/[code]'),
      'app',
      on,
    );
    expect(short?.headers.get('location')).toBe('https://luna.menu/t/K7Q2M9XD');
    // Staff pages and non-GET requests are never redirected.
    expect(
      await routeByHost(event('https://app.luna.com/login', '/(auth)/login'), 'app', on),
    ).toBeNull();
    expect(
      await routeByHost(
        event('https://app.luna.com/order/cafe-one/T1', '/(store)/order/[slug]/[table]', 'POST'),
        'app',
        on,
      ),
    ).toBeNull();
  });
});
