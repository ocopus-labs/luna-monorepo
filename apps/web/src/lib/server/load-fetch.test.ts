/* eslint-disable no-restricted-syntax -- these tests pin which API paths the SSR forwarder matches; nothing here calls the API */
import { describe, expect, it } from 'vitest';
import {
  loadApiHeaders,
  loadApiTarget,
  paletteFromLoad,
  serializedLoadHeader,
  withoutSessionToken,
} from './load-fetch';
import { rememberWorkspace, tenantFromPath } from './launch';

const PAGE = 'http://app.test';
const API = 'http://api.internal:3000';

describe('loadApiTarget: which SSR fetches go to API_ORIGIN (TAURI-02)', () => {
  it('rewrites same-origin /api requests, keeping path and query', () => {
    const target = loadApiTarget(new URL(`${PAGE}/api/v1/business?x=1`), PAGE, API);
    expect(target?.href).toBe(`${API}/api/v1/business?x=1`);
    expect(loadApiTarget(new URL(`${PAGE}/api/auth/get-session`), PAGE, API)?.href).toBe(
      `${API}/api/auth/get-session`,
    );
  });

  it('leaves everything else alone (other origins, app routes, look-alikes)', () => {
    expect(loadApiTarget(new URL(`${API}/api/v1/business`), PAGE, API)).toBeNull();
    expect(loadApiTarget(new URL('https://evil.test/api/v1/x'), PAGE, API)).toBeNull();
    expect(loadApiTarget(new URL(`${PAGE}/dashboard`), PAGE, API)).toBeNull();
    expect(loadApiTarget(new URL(`${PAGE}/apiary`), PAGE, API)).toBeNull();
  });
});

describe('loadApiHeaders: only the cookie and the caller address are forwarded', () => {
  it('forwards the caller cookie for a credentialed request, plus x-forwarded-for', () => {
    const request = new Request(`${PAGE}/api/v1/x`, {
      credentials: 'include',
      headers: { accept: 'application/json', cookie: 'stale=1' },
    });
    const headers = loadApiHeaders(request, { cookie: 'session=abc', clientAddress: '1.2.3.4' });
    expect(headers.get('cookie')).toBe('session=abc');
    expect(headers.get('x-forwarded-for')).toBe('1.2.3.4');
    expect(headers.get('accept')).toBe('application/json');
  });

  it('never sends a cookie on an anonymous (credentials: omit) request', () => {
    const request = new Request(`${PAGE}/api/v1/maintenance/status`, { credentials: 'omit' });
    const headers = loadApiHeaders(request, { cookie: 'session=abc', clientAddress: null });
    expect(headers.get('cookie')).toBeNull();
    expect(headers.get('x-forwarded-for')).toBeNull();
  });
});

describe('serializedLoadHeader', () => {
  it('lets loads read what openapi-fetch and toApiError read, nothing else', () => {
    for (const h of ['content-type', 'Content-Length', 'transfer-encoding', 'retry-after']) {
      expect(serializedLoadHeader(h)).toBe(true);
    }
    expect(serializedLoadHeader('set-cookie')).toBe(false);
    expect(serializedLoadHeader('set-auth-token')).toBe(false);
  });
});

describe('withoutSessionToken: the token never reaches the inlined SSR data', () => {
  it('drops session.token from get-session and keeps the rest', async () => {
    const body = {
      user: { id: 'u1', email: 'a@b.c' },
      session: { id: 's1', token: 'secret', expiresAt: '2026-10-20T00:00:00Z' },
    };
    const res = await withoutSessionToken(
      '/api/auth/get-session',
      new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json', 'content-length': '999' },
      }),
    );
    const out = await res.json();
    expect(out.session).toEqual({ id: 's1', expiresAt: '2026-10-20T00:00:00Z' });
    expect(out.user).toEqual(body.user);
    expect(res.headers.get('content-length')).toBeNull();
    expect(res.headers.get('content-type')).toBe('application/json');
  });

  it('passes other paths, errors and signed-out answers through untouched', async () => {
    const other = new Response('{"session":{"token":"x"}}');
    expect(await withoutSessionToken('/api/v1/account/profile', other)).toBe(other);
    const failed = new Response('{}', { status: 500 });
    expect(await withoutSessionToken('/api/auth/get-session', failed)).toBe(failed);
    const signedOut = new Response('null');
    expect(await withoutSessionToken('/api/auth/get-session', signedOut)).toBe(signedOut);
  });
});

describe('paletteFromLoad: the first paint wears the business palette', () => {
  const context = (palette: string) => ({
    business: {
      id: 'b1',
      name: 'Acme',
      slug: 'acme',
      type: 'restaurant',
      status: 'active',
      settings: { palette },
      enabledFeatures: [],
    },
    userRole: 'staff',
    billing: { tier: 'PRO', planSlug: 'pro', status: 'active' },
  });

  it('reads it from the tenant context read', async () => {
    const res = new Response(JSON.stringify(context('graphite')));
    expect(await paletteFromLoad('GET', '/api/v1/business/slug/acme/context', res)).toBe(
      'graphite',
    );
  });

  it('ignores other reads, writes and failures', async () => {
    const body = JSON.stringify(context('graphite'));
    expect(await paletteFromLoad('GET', '/api/v1/business', new Response(body))).toBeNull();
    expect(
      await paletteFromLoad('POST', '/api/v1/business/slug/acme/context', new Response(body)),
    ).toBeNull();
    expect(
      await paletteFromLoad(
        'GET',
        '/api/v1/business/slug/acme/context',
        new Response(body, { status: 404 }),
      ),
    ).toBeNull();
  });
});

describe('the /launch device cookies (pwa-brief §4.2)', () => {
  function jar(initial: Record<string, string> = {}) {
    const values = new Map(Object.entries(initial));
    const set: string[] = [];
    return {
      set,
      cookies: {
        get: (name: string) => values.get(name),
        set: (name: string, value: string) => {
          values.set(name, value);
          set.push(`${name}=${value}`);
        },
      } as never,
    };
  }

  it('reads the workspace from a tenant path only', () => {
    expect(tenantFromPath('/restaurant/acme/pos/new-order')).toEqual({
      type: 'restaurant',
      slug: 'acme',
    });
    expect(tenantFromPath('/dashboard/billing')).toBeNull();
    expect(tenantFromPath('/launch/pos')).toBeNull();
    expect(tenantFromPath('/restaurant')).toBeNull();
  });

  it('stores the workspace and surface, and only when they change', () => {
    const a = jar();
    rememberWorkspace(a.cookies, '/cafe/acme/kitchen-display');
    expect(a.set).toEqual(['ocopus_last_ws=cafe/acme', 'ocopus_last_surface=kds']);
    const b = jar({ ocopus_last_ws: 'cafe/acme', ocopus_last_surface: 'kds' });
    rememberWorkspace(b.cookies, '/cafe/acme/kitchen-display');
    expect(b.set).toEqual([]);
    const c = jar();
    rememberWorkspace(c.cookies, '/order-online/acme');
    expect(c.set).toEqual([]);
  });
});
