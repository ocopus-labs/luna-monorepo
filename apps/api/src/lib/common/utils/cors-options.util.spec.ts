import {
  corsOptionsDelegate,
  corsOptionsFor,
  socketCorsOptionsFor,
} from './cors-options.util';
import { nativeAppOrigins } from './frontend-url.util';

/** TAURI-03: native app shells get uncredentialed CORS, device-signed only. */
describe('native app origins', () => {
  const env = {
    FRONTEND_URL: process.env.FRONTEND_URL,
    NATIVE_APP_ORIGINS: process.env.NATIVE_APP_ORIGINS,
  };
  beforeEach(() => {
    process.env.FRONTEND_URL = 'http://localhost:5173';
    process.env.NATIVE_APP_ORIGINS =
      'https://tauri.localhost, capacitor://localhost, *, http://localhost:5173';
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('drops wildcards and web origins from the native list', () => {
    expect(nativeAppOrigins()).toEqual([
      'https://tauri.localhost',
      'capacitor://localhost',
    ]);
  });

  it('allows a device-signed request and its preflight, without credentials', () => {
    const signed = corsOptionsFor({
      method: 'GET',
      originalUrl: '/api/v1/business/b/devices',
      headers: {
        origin: 'https://tauri.localhost',
        'x-ocopus-device-sig': 's',
      },
    });
    expect(signed).toMatchObject({
      origin: 'https://tauri.localhost',
      credentials: false,
      exposedHeaders: expect.arrayContaining(['set-auth-token']),
    });
    const preflight = corsOptionsFor({
      method: 'OPTIONS',
      originalUrl: '/api/auth/sign-in/email',
      headers: {
        origin: 'capacitor://localhost',
        'access-control-request-headers': 'content-type, X-Ocopus-Device-Sig',
      },
    });
    expect(preflight).toMatchObject({
      origin: 'capacitor://localhost',
      credentials: false,
    });
  });

  it('lets the app build header (x-ocopus-client) through a native preflight (NAT-03)', () => {
    const preflight = corsOptionsFor({
      method: 'OPTIONS',
      originalUrl: '/api/v1/account/dashboard',
      headers: {
        origin: 'https://localhost',
        'access-control-request-headers':
          'authorization, x-ocopus-client, x-ocopus-device-sig',
      },
    });
    expect(preflight).toEqual({ origin: false });
    process.env.NATIVE_APP_ORIGINS = 'https://localhost';
    const allowed = corsOptionsFor({
      method: 'OPTIONS',
      originalUrl: '/api/v1/account/dashboard',
      headers: {
        origin: 'https://localhost',
        'access-control-request-headers':
          'authorization, x-ocopus-client, x-ocopus-device-sig',
      },
    });
    expect(allowed).toMatchObject({
      origin: 'https://localhost',
      credentials: false,
    });
    for (const header of [
      'x-ocopus-client',
      'x-ocopus-device-sig',
      'authorization',
    ]) {
      expect(allowed.allowedHeaders).toContain(header);
    }
  });

  it('refuses a native origin without device headers (never cookie-trusted)', () => {
    expect(
      corsOptionsFor({
        method: 'GET',
        originalUrl: '/api/v1/account/dashboard',
        headers: { origin: 'https://tauri.localhost' },
      }),
    ).toEqual({ origin: false });
  });

  it('socket CORS: web credentialed, native uncredentialed, others none', () => {
    expect(
      socketCorsOptionsFor({ headers: { origin: 'http://localhost:5173' } }),
    ).toEqual({ origin: 'http://localhost:5173', credentials: true });
    expect(
      socketCorsOptionsFor({ headers: { origin: 'capacitor://localhost' } }),
    ).toEqual({ origin: 'capacitor://localhost', credentials: false });
    expect(
      socketCorsOptionsFor({ headers: { origin: 'https://evil.test' } }),
    ).toEqual({ origin: false });
  });
});

/**
 * MKT-OPS-1: the marketing site may read the public plan list cross-origin
 * without credentials; the web app keeps credentialed CORS everywhere.
 */
describe('corsOptionsFor', () => {
  const env = {
    FRONTEND_URL: process.env.FRONTEND_URL,
    MARKETING_URL: process.env.MARKETING_URL,
  };
  beforeEach(() => {
    process.env.FRONTEND_URL = 'http://localhost:5173,https://app.example.in';
    process.env.MARKETING_URL = 'https://example.in, http://localhost:4321/';
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const req = (origin: string | undefined, method: string, url: string) => ({
    method,
    originalUrl: url,
    headers: { origin },
  });

  it('gives a frontend origin credentialed CORS on every route', () => {
    for (const [method, url] of [
      ['POST', '/api/v1/orders'],
      ['GET', '/api/v1/subscription/plans'],
    ]) {
      expect(
        corsOptionsFor(req('https://app.example.in', method, url)),
      ).toEqual({
        origin: 'https://app.example.in',
        credentials: true,
        // Date: the read layer's clock-skew estimate (BE-READ-01).
        exposedHeaders: ['date'],
      });
    }
  });

  it('lets a marketing origin GET the plan list without credentials', () => {
    const expected = {
      origin: 'https://example.in',
      credentials: false,
      methods: ['GET', 'OPTIONS'],
    };
    expect(
      corsOptionsFor(
        req('https://example.in', 'GET', '/api/v1/subscription/plans'),
      ),
    ).toEqual(expected);
    expect(
      corsOptionsFor(
        req('https://example.in', 'OPTIONS', '/api/v1/subscription/plans?x=1'),
      ),
    ).toEqual(expected);
    // The trailing slash in MARKETING_URL is normalised.
    expect(
      corsOptionsFor(
        req('http://localhost:4321', 'GET', '/api/v1/subscription/plans/'),
      ).origin,
    ).toBe('http://localhost:4321');
  });

  it('refuses a marketing origin on any other route or method', () => {
    for (const [method, url] of [
      ['POST', '/api/v1/subscription/plans'],
      ['GET', '/api/v1/subscription/businesses'],
      ['GET', '/api/auth/get-session'],
      ['GET', '/api/v1/subscription/plans-other'],
    ]) {
      expect(corsOptionsFor(req('https://example.in', method, url))).toEqual({
        origin: false,
      });
    }
  });

  it('refuses unknown and missing origins, and has no marketing origin by default', () => {
    expect(
      corsOptionsFor(
        req('https://evil.test', 'GET', '/api/v1/subscription/plans'),
      ),
    ).toEqual({ origin: false });
    expect(
      corsOptionsFor(req(undefined, 'GET', '/api/v1/subscription/plans')),
    ).toEqual({ origin: false });
    delete process.env.MARKETING_URL;
    expect(
      corsOptionsFor(
        req('https://example.in', 'GET', '/api/v1/subscription/plans'),
      ),
    ).toEqual({ origin: false });
  });

  it('a marketing origin is not a frontend origin', () => {
    process.env.FRONTEND_URL = 'https://app.example.in';
    expect(
      corsOptionsFor(req('https://example.in', 'POST', '/api/v1/account')),
    ).toEqual({ origin: false });
  });

  it('answers through the enableCors callback', () => {
    const cb = jest.fn();
    corsOptionsDelegate(
      req('https://example.in', 'GET', '/api/v1/subscription/plans'),
      cb,
    );
    expect(cb).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ credentials: false }),
    );
  });
});
