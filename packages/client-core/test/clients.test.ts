import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/query-core';
import { unwrap } from '@ocopus/contract';
import {
  ApiError,
  apiUrl,
  clearAllQueries,
  contextFailure,
  createCustomerClient,
  createQueryClient,
  DEFAULT_STALE_MS,
  isLiveQueryKey,
  ordersKeys,
  createStaffAuth,
  createStaffClient,
  parseBusinessContext,
  parseBusinessList,
  queryKeys,
  releaseBusiness,
  shouldRetryQuery,
} from '../src';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

describe('staff and customer clients (FND-FR-21)', () => {
  it('runs the 401 policy of its own client only', async () => {
    const onStaff = vi.fn();
    const onCustomer = vi.fn();
    const fetch = vi.fn(async () => json(401, { statusCode: 401, message: 'Unauthorized' }));
    const staff = createStaffClient({
      baseUrl: 'https://api.test',
      fetch,
      onUnauthorized: onStaff,
    });
    const customer = createCustomerClient({
      baseUrl: 'https://api.test',
      fetch,
      onUnauthorized: onCustomer,
    });

    await expect(unwrap(staff.api.GET('/api/v1/business'))).rejects.toMatchObject({ status: 401 });
    expect(onStaff).toHaveBeenCalledOnce();
    expect(onCustomer).not.toHaveBeenCalled();

    await expect(unwrap(customer.api.GET('/api/v1/business'))).rejects.toBeInstanceOf(ApiError);
    expect(onCustomer).toHaveBeenCalledOnce();
    expect(onStaff).toHaveBeenCalledOnce();
  });

  it('routes a 503 maintenance body to the maintenance hook', async () => {
    const onMaintenance = vi.fn();
    const fetch = vi.fn(async () => json(503, { maintenance: true }));
    const staff = createStaffClient({ baseUrl: 'https://api.test', fetch, onMaintenance });
    await expect(unwrap(staff.api.GET('/api/v1/business'))).rejects.toMatchObject({ status: 503 });
    expect(onMaintenance).toHaveBeenCalledOnce();
  });

  it('sends cookies, never caches, and times out', async () => {
    let seen: Request | undefined;
    const fetch = vi.fn(async (req: Request) => {
      seen = req;
      return new Promise<Response>((_, reject) =>
        req.signal.addEventListener('abort', () => reject(req.signal.reason)),
      );
    });
    const staff = createStaffClient({ baseUrl: 'https://api.test/', fetch, timeoutMs: 20 });
    const error = await unwrap(staff.api.GET('/api/v1/business')).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 0 });
    expect(seen?.url).toBe('https://api.test/api/v1/business');
    expect(seen?.credentials).toBe('include');
    expect(seen?.cache).toBe('no-store');
  });

  it('joins URLs with exactly one slash', () => {
    expect(apiUrl('https://api.test/', '/api/auth/get-session')).toBe(
      'https://api.test/api/auth/get-session',
    );
    expect(apiUrl('', 'api/v1/x')).toBe('/api/v1/x');
  });
});

describe('staff auth (Better Auth /api/auth)', () => {
  it('reads the session and handles a signed-out null', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        json(200, {
          user: { id: 'u1', email: 'a@b.c', name: 'A', emailVerified: true },
          session: { id: 's', expiresAt: 'x' },
        }),
      )
      .mockResolvedValueOnce(new Response('null', { status: 200 }));
    const auth = createStaffAuth({
      baseUrl: 'https://api.test',
      fetch,
      headers: { cookie: 'a=b' },
    });
    expect((await auth.getSession())?.user.id).toBe('u1');
    expect(await auth.getSession()).toBeNull();
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.test/api/auth/get-session');
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>).cookie).toBe('a=b');
  });

  it('surfaces the two-factor step', async () => {
    const auth = createStaffAuth({
      baseUrl: '',
      fetch: vi.fn(async () => json(200, { twoFactorRedirect: true })),
    });
    expect(await auth.signInEmail({ email: 'a@b.c', password: 'x' })).toEqual({
      kind: 'two-factor',
    });
  });

  it('throws ApiError with the Better Auth code and message', async () => {
    const auth = createStaffAuth({
      baseUrl: '',
      fetch: vi.fn(async () =>
        json(401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' }),
      ),
    });
    await expect(auth.signInEmail({ email: 'a@b.c', password: 'x' })).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_EMAIL_OR_PASSWORD',
      message: 'Invalid email or password',
    });
  });

  it('verifies a TOTP code', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      json(200, { token: 't', user: { id: 'u1' } }),
    );
    const auth = createStaffAuth({ baseUrl: 'https://api.test', fetch });
    expect((await auth.verifyTotp({ code: '123456' })).user.id).toBe('u1');
    expect(fetch.mock.calls[0]?.[0]).toBe('https://api.test/api/auth/two-factor/verify-totp');
  });

  it('returns the Google URL for social sign-in', async () => {
    const fetch = vi.fn(async () =>
      json(200, { url: 'https://accounts.google.com/x', redirect: true }),
    );
    const auth = createStaffAuth({ baseUrl: '', fetch });
    expect(
      await auth.signInSocial({ provider: 'google', callbackURL: 'https://app.test/dashboard' }),
    ).toEqual({
      url: 'https://accounts.google.com/x',
    });
  });
});

describe('query layer (§6)', () => {
  it('retries only transient read failures, at most 3 times', () => {
    expect(shouldRetryQuery(0, new ApiError({ status: 0, message: '' }))).toBe(true);
    expect(shouldRetryQuery(0, new ApiError({ status: 503, message: '' }))).toBe(true);
    expect(shouldRetryQuery(3, new ApiError({ status: 503, message: '' }))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError({ status: 403, message: '' }))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError({ status: 429, message: '' }))).toBe(false);
    expect(shouldRetryQuery(0, new Error('x'))).toBe(false);
  });

  it('keeps data fresh 30 s, live order keys stale at once, and never retries mutations', () => {
    const client = createQueryClient();
    const q = (queryKey: readonly unknown[]) => client.getQueryCache().build(client, { queryKey });
    const stale = client.getDefaultOptions().queries?.staleTime as (query: unknown) => number;
    const focus = client.getDefaultOptions().queries?.refetchOnWindowFocus as (query: unknown) => boolean;
    expect(stale(q(['biz', 'b1', 'menu']))).toBe(DEFAULT_STALE_MS);
    expect(focus(q(['biz', 'b1', 'menu']))).toBe(false);
    expect(stale(q(ordersKeys.active('b1')))).toBe(0);
    expect(focus(q(ordersKeys.counts('b1')))).toBe(true);
    expect(stale(q(['biz', 'b1', 'orders', 'kds', 'all']))).toBe(0);
    // Yesterday's summary is a closed range.
    expect(stale(q([...ordersKeys.summary('b1', { limit: 1, offset: 0 }), 'past']))).toBe(DEFAULT_STALE_MS);
    expect(client.getDefaultOptions().mutations?.retry).toBe(false);
  });

  it('isLiveQueryKey: orders views and public boards only', () => {
    expect(isLiveQueryKey(['biz', 'b', 'orders', 'approvals', 0, 5])).toBe(true);
    expect(isLiveQueryKey(['display', 'acme'])).toBe(true);
    expect(isLiveQueryKey(['biz', 'b', 'kitchen-stations'])).toBe(false);
    expect(isLiveQueryKey(['account', 'profile'])).toBe(false);
    expect(isLiveQueryKey(['biz', 'b', 'orders', 'summary', {}, 'past'])).toBe(false);
  });

  it('releases one business without touching another (FND-FR-09)', async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.businessResource('a', 'orders'), [1]);
    client.setQueryData(queryKeys.businessResource('b', 'orders'), [2]);
    client.setQueryData(queryKeys.session(), { id: 'u' });
    await releaseBusiness(client, 'a');
    expect(client.getQueryData(queryKeys.businessResource('a', 'orders'))).toBeUndefined();
    expect(client.getQueryData(queryKeys.businessResource('b', 'orders'))).toEqual([2]);
    await clearAllQueries(client);
    expect(client.getQueryData(queryKeys.session())).toBeUndefined();
  });
});

describe('business context (§3)', () => {
  const business = {
    id: 'b1',
      slug: 'acme',
      name: 'Acme',
      type: 'restaurant',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    enabledFeatures: ['pos', 'orders'],
    featureGraceExpiresAt: '2026-11-01T00:00:00Z',
    address: {},
    contact: {},
    businessInfo: {},
    ownerId: 'u1',
    settings: { palette: 'graphite' as const },
    configSource: 'local',
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
  };
  const raw = {
    business,
    userRole: 'manager',
    effectivePermissions: [],
    franchiseAccess: false,
    impersonation: null,
    billing: {
      planSlug: 'pro',
      planName: 'Pro',
      tier: 'PRO',
      entitled: 'paid',
      status: 'active',
      source: 'dodo',
      currentPeriodEnd: '2026-11-01T00:00:00Z',
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      compUntil: null,
      pastDueEndsAt: null,
      pendingPlanName: null,
      pendingPlanEffectiveAt: null,
      graceExpiresAt: null,
      grants: [] as string[],
      grantedTier: null,
      grantsValidUntil: null,
      endingGrants: [] as never[],
    } as const,
  };

  it('parses the context and derives tier and grace', () => {
    const ctx = parseBusinessContext(raw, new Date('2026-10-06T00:00:00Z'));
    expect(ctx.role).toBe('manager');
    expect(ctx.tier).toBe('PRO');
    expect(ctx.graceActive).toBe(true);
    expect(ctx.business.enabledFeatures).toEqual(['pos', 'orders']);
    expect(ctx.business.palette).toBe('graphite');
    expect(ctx.subscription.planName).toBe('Pro');
    // The tier is the server's (the one the feature guard enforces).
    expect(
      parseBusinessContext({ ...raw, billing: { ...raw.billing, tier: 'FREE', entitled: 'free' } }).tier,
    ).toBe('FREE');
  });

  it('product flags: catalog keys only, defaults when absent or of the wrong kind', () => {
    expect(parseBusinessContext(raw).flags).toEqual({ replay_android: false });
    expect(
      parseBusinessContext({ ...raw, flags: { replay_android: true, unknown_flag: true } }).flags,
    ).toEqual({ replay_android: true });
    expect(parseBusinessContext({ ...raw, flags: { replay_android: 'yes' } }).flags).toEqual({
      replay_android: false,
    });
  });

  it('FY start: the stored month, else April in India and January elsewhere', () => {
    const fy = (b: Record<string, unknown>) =>
      parseBusinessContext({ ...raw, business: { ...business, ...b } } as typeof raw).business.fyStartMonth;
    // INR, nothing stored → April (the API numbers invoices `2026-27`).
    expect(fy({})).toBe(4);
    expect(fy({ currency: 'USD', address: { country: 'in' } })).toBe(4);
    expect(fy({ currency: 'GBP', address: { country: 'uk' } })).toBe(1);
    expect(fy({ currency: 'USD', address: {} })).toBe(1);
    // A stored month wins, January included.
    expect(fy({ settings: { palette: 'graphite', tax: { financialYearStart: 1 } } })).toBe(1);
    expect(fy({ currency: 'GBP', address: { country: 'uk' }, settings: { palette: 'graphite', tax: { financialYearStart: 4 } } })).toBe(4);
  });

  it('drops deleted businesses from the switcher list and keeps the role', () => {
    expect(
      parseBusinessList({
        businesses: [
          { ...business, role: 'restaurant_owner', franchiseAccess: false },
          { ...business, id: 'b2', status: 'deleted', role: 'manager', franchiseAccess: false },
        ],
      }).map((b) => [b.id, b.role]),
    ).toEqual([['b1', 'restaurant_owner']]);
  });

  it('maps failures to the §3.2 screens, never to login', () => {
    expect(
      contextFailure(new ApiError({ status: 403, code: 'BUSINESS_SUSPENDED', message: '' })),
    ).toBe('suspended');
    expect(
      contextFailure(new ApiError({ status: 403, code: 'BUSINESS_DELETED', message: '' })),
    ).toBe('deleted');
    expect(contextFailure(new ApiError({ status: 403, message: '' }))).toBe('no-access');
    expect(contextFailure(new ApiError({ status: 404, message: '' }))).toBe('no-access');
    expect(contextFailure(new ApiError({ status: 0, message: '' }))).toBe('retryable');
    expect(contextFailure(new ApiError({ status: 502, message: '' }))).toBe('retryable');
  });
});
