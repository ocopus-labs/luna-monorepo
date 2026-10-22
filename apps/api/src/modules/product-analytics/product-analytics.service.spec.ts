import type { ServerErrorReport } from 'src/lib/common/filters/server-error-report';
import {
  assertProductAnalyticsEnv,
  productAnalyticsConfig,
} from './config/product-analytics.config';
import {
  ERROR_REPORT_LIMITS,
  POSTHOG_CLIENT_SETTINGS,
  ProductAnalyticsService,
  createPostHogClient,
  type ProductAnalyticsClient,
} from './product-analytics.service';

/**
 * PostHog plan §1.7: off without a key, refused under test, capture only
 * queues (never awaited), a bounded queue, scrubbed and rate-limited 5xx
 * reports, a bounded shutdown flush.
 */

const DEV = { NODE_ENV: 'development', POSTHOG_KEY: 'phc_test' };

type Captured = { properties: Record<string, unknown> };

function fakeClient() {
  return {
    capture: jest.fn<unknown, [Captured]>(),
    captureException: jest.fn<void, [Error, string, Record<string, unknown>]>(),
    shutdown: jest.fn<Promise<void>, [number]>().mockResolvedValue(undefined),
    isLocalEvaluationReady: jest.fn(() => false),
    getAllFlags: jest.fn<Promise<Record<string, unknown>>, unknown[]>(),
  };
}

function make(env: Record<string, string | undefined> = DEV, now = () => 0) {
  const client = fakeClient();
  const createClient = jest.fn<ProductAnalyticsClient, [unknown]>(
    () => client as unknown as ProductAnalyticsClient,
  );
  const service = new ProductAnalyticsService({ env, createClient, now });
  return { service, client, createClient };
}

const report = (over: Partial<ServerErrorReport> = {}): ServerErrorReport => ({
  name: 'TypeError',
  message: 'boom',
  frames: ['at f (dist/x.js:1:1)'],
  status: 500,
  method: 'POST',
  route: '/api/v1/business/:businessId/orders',
  businessId: 'b1',
  ...over,
});

describe('product analytics env', () => {
  it('is off without POSTHOG_KEY, whatever else is set', () => {
    expect(productAnalyticsConfig({ POSTHOG_HOST: 'http://x' })).toBeNull();
    expect(() => assertProductAnalyticsEnv({ NODE_ENV: 'test' })).not.toThrow();
  });

  it('refuses a key under NODE_ENV=test', () => {
    expect(() =>
      assertProductAnalyticsEnv({ NODE_ENV: 'test', POSTHOG_KEY: 'phc_x' }),
    ).toThrow(/NODE_ENV=test/);
    expect(
      () =>
        new ProductAnalyticsService({
          env: { NODE_ENV: 'test', POSTHOG_KEY: 'phc_x' },
        }),
    ).toThrow(/NODE_ENV=test/);
  });

  it('needs a bare https origin, always', () => {
    expect(productAnalyticsConfig(DEV)).toEqual({
      key: 'phc_test',
      host: 'https://eu.i.posthog.com',
      flagsKey: null,
    });
    expect(() =>
      assertProductAnalyticsEnv({
        ...DEV,
        POSTHOG_HOST: 'http://eu.i.posthog.com',
      }),
    ).toThrow(/https/);
    expect(() =>
      assertProductAnalyticsEnv({
        ...DEV,
        POSTHOG_HOST: 'https://u:p@eu.i.posthog.com',
      }),
    ).toThrow(/bare origin/);
    expect(() =>
      assertProductAnalyticsEnv({
        ...DEV,
        POSTHOG_HOST: 'http://127.0.0.1:4555',
      }),
    ).toThrow(/https/);
    expect(() =>
      assertProductAnalyticsEnv({ ...DEV, POSTHOG_HOST: 'not a url' }),
    ).toThrow(/not a URL/);
    expect(
      productAnalyticsConfig({
        ...DEV,
        POSTHOG_HOST: 'https://127.0.0.1:4555/',
      })?.host,
    ).toBe('https://127.0.0.1:4555');
  });
});

describe('ProductAnalyticsService', () => {
  it('builds no client (so no timers) and does nothing when the key is unset', async () => {
    const createClient = jest.fn();
    const service = new ProductAnalyticsService({
      env: { NODE_ENV: 'development' },
      createClient,
    });
    expect(service.enabled).toBe(false);
    expect(createClient).not.toHaveBeenCalled();
    service.capture('b1', 'business_created', { business_type: 'restaurant' });
    service.reportServerError(report());
    expect(
      service.localFlags('u1', {
        groups: {},
        groupProperties: {},
        personProperties: {},
        flagKeys: [],
      }),
    ).toBeNull();
    await expect(service.onApplicationShutdown()).resolves.toBeUndefined();
  });

  it('is off under jest by default (NODE_ENV=test, no key)', () => {
    expect(new ProductAnalyticsService().enabled).toBe(false);
  });

  it('captures a catalog server event about the business, with no person', () => {
    const { service, client } = make();
    service.capture('b1', 'order_created', {
      channel: 'pos',
      order_type: 'dine_in',
      offline: false,
    });
    expect(client.capture).toHaveBeenCalledWith({
      distinctId: 'business_b1',
      event: 'order_created',
      properties: {
        channel: 'pos',
        order_type: 'dine_in',
        offline: false,
        $process_person_profile: false,
      },
      groups: { business: 'b1' },
      disableGeoip: true,
    });
  });

  it('drops undeclared or out-of-catalog properties', () => {
    const { service, client } = make();
    service.capture('b1', 'order_created', {
      channel: 'pos',
      order_type: 'spaceship' as never,
      offline: true,
      total: 499,
    } as never);
    const props = client.capture.mock.calls[0][0].properties;
    expect(props).toEqual({
      channel: 'pos',
      offline: true,
      $process_person_profile: false,
    });
  });

  it('returns at once: capture is never awaited and never throws', () => {
    const client = fakeClient();
    client.capture.mockImplementation(() => new Promise(() => undefined));
    const service = new ProductAnalyticsService({
      env: DEV,
      createClient: () => client as unknown as ProductAnalyticsClient,
    });
    expect(
      service.capture('b1', 'business_created', { business_type: 'cafe' }),
    ).toBeUndefined();
    client.capture.mockImplementation(() => {
      throw new Error('sdk');
    });
    expect(() =>
      service.capture('b1', 'business_created', { business_type: 'cafe' }),
    ).not.toThrow();
  });

  it('configures the SDK with a bounded queue, short timeouts and no geoip', () => {
    const { createClient } = make({ ...DEV, POSTHOG_FLAGS_KEY: 'phs_x' });
    expect(createClient).toHaveBeenCalledWith({
      key: 'phc_test',
      host: 'https://eu.i.posthog.com',
      flagsKey: 'phs_x',
    });
    expect(POSTHOG_CLIENT_SETTINGS).toMatchObject({
      flushAt: 50,
      flushInterval: 10_000,
      maxQueueSize: 1_000,
      requestTimeout: 3_000,
      fetchRetryCount: 1,
    });
  });

  it('the real SDK keeps at most maxQueueSize events while the sink hangs', async () => {
    const quiet = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const sent: number[] = [];
    // Resolved by the first request. The SDK gzips a batch before sending it
    // (zlib on the thread pool), so how many event-loop turns that takes
    // depends on machine load: wait for the request itself, not a count of
    // turns (a fixed count failed under a parallel full-suite run).
    let firstRequest!: () => void;
    const requested = new Promise<void>((resolve) => (firstRequest = resolve));
    const client = createPostHogClient(
      { key: 'phc_test', host: 'https://eu.i.posthog.com', flagsKey: null },
      {
        fetch: (_url, options) => {
          const body = typeof options.body === 'string' ? options.body : '';
          sent.push(body.length);
          firstRequest();
          return new Promise(() => undefined);
        },
      },
    );
    for (let i = 0; i < 2_500; i++) {
      client.capture({
        distinctId: 'business_b1',
        event: 'business_created',
        properties: { i },
      });
    }
    // Every event's preparation is promise-only, so all 2,500 are queued
    // (oldest dropped past the cap) before the gzip of the first batch
    // finishes and the request goes; the hanging request keeps them queued.
    await requested;
    const queue = (client.getPersistedProperty('queue' as never) ??
      []) as unknown[];
    expect(queue.length).toBeLessThanOrEqual(
      POSTHOG_CLIENT_SETTINGS.maxQueueSize,
    );
    expect(queue.length).toBeGreaterThan(
      POSTHOG_CLIENT_SETTINGS.maxQueueSize / 2,
    );
    expect(sent.length).toBeGreaterThan(0);
    await client.shutdown(10);
    quiet.mockRestore();
  });

  describe('server error reports', () => {
    it('sends the scrubbed report as an exception about the business, no person', () => {
      const { service, client } = make();
      service.reportServerError(report({ message: 'failed for [email]' }));
      expect(client.captureException).toHaveBeenCalledTimes(1);
      const [error, distinctId, props] = client.captureException.mock.calls[0];
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('TypeError');
      expect(error.message).toBe('failed for [email]');
      expect(error.stack).toBe(
        'TypeError: failed for [email]\n    at f (dist/x.js:1:1)',
      );
      expect(distinctId).toBe('business_b1');
      expect(props).toEqual({
        $process_person_profile: false,
        http_status: 500,
        http_method: 'POST',
        route: '/api/v1/business/:businessId/orders',
        $groups: { business: 'b1' },
      });
    });

    it('uses a server distinct id when no business was verified', () => {
      const { service, client } = make();
      service.reportServerError(report({ businessId: null }));
      expect(client.captureException.mock.calls[0][1]).toBe('server_api');
      expect(client.captureException.mock.calls[0][2]).not.toHaveProperty(
        '$groups',
      );
    });

    it('sends one per fingerprint a minute', () => {
      let t = 1_000;
      const { service, client } = make(DEV, () => t);
      service.reportServerError(report());
      service.reportServerError(report());
      expect(client.captureException).toHaveBeenCalledTimes(1);
      service.reportServerError(report({ route: '/api/v1/other' }));
      expect(client.captureException).toHaveBeenCalledTimes(2);
      t += ERROR_REPORT_LIMITS.windowMs;
      service.reportServerError(report());
      expect(client.captureException).toHaveBeenCalledTimes(3);
    });

    it('sends at most 60 a minute in all', () => {
      let t = 5_000;
      const { service, client } = make(DEV, () => t);
      for (let i = 0; i < 100; i++)
        service.reportServerError(report({ route: `/r/${i}` }));
      expect(client.captureException).toHaveBeenCalledTimes(
        ERROR_REPORT_LIMITS.total,
      );
      t += ERROR_REPORT_LIMITS.windowMs;
      service.reportServerError(report({ route: '/r/new' }));
      expect(client.captureException).toHaveBeenCalledTimes(
        ERROR_REPORT_LIMITS.total + 1,
      );
    });

    it('never throws when the SDK does', () => {
      const { service, client } = make();
      client.captureException.mockImplementation(() => {
        throw new Error('sdk');
      });
      expect(() => service.reportServerError(report())).not.toThrow();
    });
  });

  describe('local flags', () => {
    const opts = {
      groups: { business: 'b1' },
      groupProperties: {},
      personProperties: {},
      flagKeys: ['replay_android'],
    };

    it('answers null without a flags key or before definitions load (never a fetch)', () => {
      const off = make();
      expect(off.service.localFlags('u1', opts)).toBeNull();
      expect(off.client.getAllFlags).not.toHaveBeenCalled();

      const loading = make({ ...DEV, POSTHOG_FLAGS_KEY: 'phs_x' });
      expect(loading.service.localFlags('u1', opts)).toBeNull();
      expect(loading.client.getAllFlags).not.toHaveBeenCalled();
    });

    it('evaluates locally only once definitions are loaded', async () => {
      const { service, client } = make({ ...DEV, POSTHOG_FLAGS_KEY: 'phs_x' });
      client.isLocalEvaluationReady.mockReturnValue(true);
      client.getAllFlags.mockResolvedValue({ replay_android: true });
      await expect(service.localFlags('u1', opts)).resolves.toEqual({
        replay_android: true,
      });
      expect(client.getAllFlags).toHaveBeenCalledWith('u1', {
        ...opts,
        onlyEvaluateLocally: true,
        disableGeoip: true,
      });
    });
  });

  it('flushes on shutdown with a timeout and swallows a failure', async () => {
    const { service, client } = make();
    await service.onApplicationShutdown();
    expect(client.shutdown).toHaveBeenCalledWith(
      POSTHOG_CLIENT_SETTINGS.shutdownTimeoutMs,
    );
    client.shutdown.mockRejectedValueOnce(new Error('network'));
    await expect(service.onApplicationShutdown()).resolves.toBeUndefined();
  });
});
