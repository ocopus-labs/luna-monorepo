import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, unwrap } from '../src';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

describe('createApiClient', () => {
  it('sends credentials and never uses the HTTP cache', async () => {
    const fetch = vi.fn(async (_req: Request) => json(200, { pricing: {}, currency: 'INR' }));
    const api = createApiClient({ baseUrl: 'https://api.test/', fetch });
    await unwrap(
      api.POST('/api/v1/business/{businessId}/orders/quote', {
        params: { path: { businessId: 'b1' } },
        body: { items: [] } as never,
      }),
    );
    const req = fetch.mock.calls[0][0];
    expect(req.url).toBe('https://api.test/api/v1/business/b1/orders/quote');
    expect(req.credentials).toBe('include');
    expect(req.cache).toBe('no-store');
  });

  it('normalises an API error into ApiError with code and message', async () => {
    const fetch = vi.fn(async () =>
      json(403, {
        statusCode: 403,
        message: ['Feature "loyalty" is not enabled'],
        error: 'Forbidden',
        code: 'FEATURE_DISABLED',
      }),
    );
    const api = createApiClient({ baseUrl: 'https://api.test', fetch });
    const err = await unwrap(
      api.GET('/api/v1/business/{businessId}/loyalty/settings' as never, {
        params: { path: { businessId: 'b1' } },
      } as never),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 403,
      code: 'FEATURE_DISABLED',
      message: 'Feature "loyalty" is not enabled',
      isKnownCode: true,
    });
  });

  it('joins validation messages and reads Retry-After', async () => {
    const fetch = vi.fn(async () =>
      json(429, { message: ['a', 'b'], code: 'RATE_LIMITED' }, { 'Retry-After': '12' }),
    );
    const api = createApiClient({ baseUrl: 'https://api.test', fetch });
    const err = (await unwrap(api.GET('/health/live' as never)).catch((e) => e)) as ApiError;
    expect(err.message).toBe('a; b');
    expect(err.retryAfterSeconds).toBe(12);
  });

  it('maps a network failure to status 0', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const api = createApiClient({ baseUrl: 'https://api.test', fetch });
    const err = (await unwrap(api.GET('/health/live' as never)).catch((e) => e)) as ApiError;
    expect(err.status).toBe(0);
  });
});
