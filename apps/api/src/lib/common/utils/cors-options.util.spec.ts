import { corsOptionsDelegate, corsOptionsFor } from './cors-options.util';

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
      ).toEqual({ origin: 'https://app.example.in', credentials: true });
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
