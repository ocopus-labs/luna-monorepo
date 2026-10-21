import { Logger } from '@nestjs/common';
import { DelayedError, UnrecoverableError } from 'bullmq';
import {
  ANALYTICS_ERASURE_FAILURE,
  DEFAULT_RETRY_AFTER_MS,
  MAX_RATE_LIMIT_DEFERRALS,
  MAX_RETRY_AFTER_MS,
  ProductAnalyticsProcessor,
  retryAfterMs,
} from './product-analytics.processor';
import { analyticsJobId } from './product-analytics-job';
import {
  assertProductAnalyticsEnv,
  personDeleteConfig,
  personDeleteWarning,
  postHogFullyOff,
} from 'src/modules/product-analytics';

/**
 * PostHog plan PR 6: the staff erasure's PostHog person + events delete.
 * Never the real API: every call goes to a stub `fetch`.
 */

const ENV = {
  NODE_ENV: 'production',
  POSTHOG_PERSONAL_API_KEY: 'phx_fake',
  POSTHOG_PROJECT_ID: '314295',
  POSTHOG_APP_HOST: 'https://eu.posthog.com',
};
/** Capture on, but no person-delete key or project id. */
const PARTLY = { NODE_ENV: 'production', POSTHOG_KEY: 'phc_fake' };
const NOW = Date.parse('2026-10-21T12:00:00.000Z');

function response(
  status: number,
  body: unknown = {},
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function make(
  env: Record<string, string | undefined> = ENV,
  reply: () => Promise<Response> = () =>
    Promise.resolve(
      response(202, {
        persons_found: 1,
        persons_deleted: 0,
        persons_queued_for_deletion: 1,
        events_queued_for_deletion: true,
        deletion_errors: [],
      }),
    ),
) {
  const tx = {
    user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    platformAuditLog: { create: auditCreate() },
  };
  const prisma = {
    platformAuditLog: { create: auditCreate() },
    $transaction: jest.fn<Promise<unknown>, [(t: typeof tx) => unknown]>((cb) =>
      Promise.resolve(cb(tx)),
    ),
  };
  const fetch = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
    reply(),
  );
  const processor = new ProductAnalyticsProcessor(prisma as never, {
    env,
    fetch: fetch as never,
    now: () => NOW,
  });
  return { processor, prisma, tx, fetch };
}

function job(
  over: { attemptsMade?: number; attempts?: number; rateLimited?: number } = {},
) {
  const j = {
    id: analyticsJobId('analytics.person_delete', 'user-1'),
    name: 'analytics.person_delete',
    data: {
      type: 'analytics.person_delete' as const,
      distinctId: 'user-1',
      ...(over.rateLimited !== undefined
        ? { rateLimited: over.rateLimited }
        : {}),
    },
    opts: { attempts: over.attempts ?? 5 },
    attemptsMade: over.attemptsMade ?? 0,
    updateData: jest.fn(function (this: { data: unknown }, d: unknown) {
      this.data = d;
      return Promise.resolve();
    }),
    moveToDelayed: jest.fn(() => Promise.resolve()),
  };
  return j;
}

interface AuditArgs {
  data: {
    action: string;
    targetType: string;
    targetId: string;
    after: Record<string, unknown>;
  };
}

function auditCreate() {
  return jest.fn<Promise<unknown>, [AuditArgs]>(() => Promise.resolve({}));
}

const auditActions = (calls: [AuditArgs][]) =>
  calls.map((c) => c[0].data.action);

describe('ProductAnalyticsProcessor (PostHog person delete)', () => {
  beforeAll(() => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });
  afterAll(() => jest.restoreAllMocks());

  it('calls persons/bulk_delete by distinct id with events and recordings, then records the erasure', async () => {
    const { processor, prisma, fetch } = make();

    await processor.process(job() as never, 'tok');

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(
      'https://eu.posthog.com/api/projects/314295/persons/bulk_delete/',
    );
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer phx_fake',
    );
    expect(JSON.parse(init.body as string)).toEqual({
      distinct_ids: ['user-1'],
      delete_events: true,
      delete_recordings: true,
    });
    expect(auditActions(prisma.platformAuditLog.create.mock.calls)).toEqual([
      'user.analytics_erased',
    ]);
    const row = prisma.platformAuditLog.create.mock.calls[0][0].data;
    expect(row).toMatchObject({
      targetType: 'user',
      targetId: 'user-1',
      after: { provider: 'posthog', personsFound: 1 },
    });
  });

  it('no person found (never consented) is still a success', async () => {
    const { processor, prisma } = make(ENV, () =>
      Promise.resolve(response(202, { persons_found: 0, deletion_errors: [] })),
    );
    await processor.process(job() as never);
    expect(prisma.platformAuditLog.create.mock.calls[0][0].data.after).toEqual({
      provider: 'posthog',
      personsFound: 0,
    });
  });

  it('a 429 waits out Retry-After without spending an attempt', async () => {
    const { processor, prisma, tx } = make(ENV, () =>
      Promise.resolve(response(429, {}, { 'retry-after': '120' })),
    );
    const j = job();

    await expect(processor.process(j as never, 'tok')).rejects.toBeInstanceOf(
      DelayedError,
    );

    expect(j.moveToDelayed).toHaveBeenCalledWith(NOW + 120_000, 'tok');
    expect(j.updateData).toHaveBeenCalledWith(
      expect.objectContaining({ rateLimited: 1 }),
    );
    expect(prisma.platformAuditLog.create).not.toHaveBeenCalled();
    expect(tx.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('a 429 without Retry-After waits the default; past the cap it counts as a failed attempt', async () => {
    const { processor, tx } = make(ENV, () => Promise.resolve(response(429)));
    const j = job();
    await expect(processor.process(j as never, 'tok')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(j.moveToDelayed).toHaveBeenCalledWith(
      NOW + DEFAULT_RETRY_AFTER_MS,
      'tok',
    );

    const capped = job({ rateLimited: MAX_RATE_LIMIT_DEFERRALS });
    const err = await processor
      .process(capped as never, 'tok')
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(DelayedError);
    expect(err).not.toBeInstanceOf(UnrecoverableError);
    expect(capped.moveToDelayed).not.toHaveBeenCalled();
    expect(tx.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('a 5xx retries (no audit row) until the last attempt, which records the failure', async () => {
    const { processor, tx } = make(ENV, () => Promise.resolve(response(503)));

    await expect(
      processor.process(job({ attemptsMade: 0 }) as never),
    ).rejects.toThrow('503');
    expect(tx.platformAuditLog.create).not.toHaveBeenCalled();

    await expect(
      processor.process(job({ attemptsMade: 4 }) as never),
    ).rejects.toThrow('503');
    expect(auditActions(tx.platformAuditLog.create.mock.calls)).toEqual([
      'user.analytics_erasure_failed',
    ]);
    expect(tx.platformAuditLog.create.mock.calls[0][0].data).toMatchObject({
      targetType: 'user',
      targetId: 'user-1',
      after: { provider: 'posthog', reason: 'HTTP_503', attempts: 5 },
    });
    // Flagged on the tombstone, without overwriting an earlier failure code.
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', deletionFailure: null },
      data: {
        deletionFailedAt: new Date(NOW),
        deletionFailure: ANALYTICS_ERASURE_FAILURE,
      },
    });
  });

  it('PostHog unreachable is retried like a 5xx', async () => {
    const { processor, tx } = make(ENV, () =>
      Promise.reject(new TypeError('fetch failed')),
    );
    const err = await processor
      .process(job() as never)
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toContain('did not answer');
    expect(tx.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('a 401/403 fails at once (retrying cannot fix a key) with an audit row', async () => {
    const { processor, tx } = make(ENV, () => Promise.resolve(response(403)));
    await expect(processor.process(job() as never)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(tx.platformAuditLog.create.mock.calls[0][0].data.after).toEqual({
      provider: 'posthog',
      reason: 'HTTP_403',
      attempts: 1,
    });
  });

  it('PostHog-reported deletion errors are a failure, never a silent success', async () => {
    const { processor, prisma } = make(ENV, () =>
      Promise.resolve(
        response(202, { persons_found: 1, deletion_errors: [{ id: 'x' }] }),
      ),
    );
    await expect(processor.process(job() as never)).rejects.toThrow(
      'deletion error',
    );
    expect(prisma.platformAuditLog.create).not.toHaveBeenCalled();
  });

  it('PostHog entirely off here: completes as a no-op, no network, no failure row or flag', async () => {
    const { processor, prisma, tx, fetch } = make({ NODE_ENV: 'production' });

    await expect(processor.process(job() as never)).resolves.toBeUndefined();

    expect(fetch).not.toHaveBeenCalled();
    expect(tx.platformAuditLog.create).not.toHaveBeenCalled();
    expect(tx.user.updateMany).not.toHaveBeenCalled();
    expect(prisma.platformAuditLog.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('partly configured (capture on, delete key/project missing): dead-letters at once with a clear error and an audit row, no network', async () => {
    const { processor, tx, fetch } = make(PARTLY);

    const err = await processor
      .process(job() as never)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toMatch(
      /POSTHOG_PERSONAL_API_KEY.*POSTHOG_PROJECT_ID/,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(tx.platformAuditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'user.analytics_erasure_failed',
      after: { reason: 'NOT_CONFIGURED' },
    });
  });

  it('a failure to write the audit row never hides the job failure', async () => {
    const { processor, prisma } = make(PARTLY);
    prisma.$transaction.mockRejectedValueOnce(new Error('db down'));
    await expect(processor.process(job() as never)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('ignores an unknown job type', async () => {
    const { processor, fetch } = make();
    await processor.process({
      name: 'analytics.other',
      data: { type: 'analytics.other' },
      opts: {},
      attemptsMade: 0,
    } as never);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('retryAfterMs', () => {
  it('reads seconds and HTTP dates, clamped', () => {
    expect(retryAfterMs('30', NOW)).toBe(30_000);
    expect(retryAfterMs(new Date(NOW + 90_000).toUTCString(), NOW)).toBe(
      90_000,
    );
    expect(retryAfterMs('999999', NOW)).toBe(MAX_RETRY_AFTER_MS);
    expect(retryAfterMs('0', NOW)).toBe(1000);
    expect(retryAfterMs('soon', NOW)).toBeNull();
    expect(retryAfterMs(null, NOW)).toBeNull();
  });
});

describe('person-delete env (PostHog plan PR 6)', () => {
  it('needs the key and a numeric project id; app host defaults to EU', () => {
    expect(personDeleteConfig({})).toHaveProperty('error');
    expect(
      personDeleteConfig({ POSTHOG_PERSONAL_API_KEY: 'phx_x' }),
    ).toHaveProperty('error');
    expect(
      personDeleteConfig({
        POSTHOG_PERSONAL_API_KEY: 'phx_x',
        POSTHOG_PROJECT_ID: '314295',
      }),
    ).toEqual({
      config: {
        personalKey: 'phx_x',
        projectId: '314295',
        appHost: 'https://eu.posthog.com',
      },
    });
  });

  it('fully off vs partly configured: only the latter warns at boot', () => {
    expect(postHogFullyOff({})).toBe(true);
    expect(personDeleteWarning({ NODE_ENV: 'production' })).toBeNull();
    expect(postHogFullyOff(PARTLY)).toBe(false);
    expect(personDeleteWarning(PARTLY)).toMatch(
      /POSTHOG_PERSONAL_API_KEY.*user\.analytics_erasure_failed/,
    );
    expect(
      personDeleteWarning({
        NODE_ENV: 'production',
        POSTHOG_PROJECT_ID: '314295',
      }),
    ).toMatch(/POSTHOG_PERSONAL_API_KEY/);
    expect(personDeleteWarning(ENV)).toBeNull();
    // A warning, never a refusal.
    expect(() => assertProductAnalyticsEnv(PARTLY)).not.toThrow();
  });

  it('boot refuses a key under test, a non-numeric project id or a non-https app host', () => {
    expect(() =>
      assertProductAnalyticsEnv({
        NODE_ENV: 'test',
        POSTHOG_PERSONAL_API_KEY: 'phx_x',
      }),
    ).toThrow(/NODE_ENV=test/);
    expect(() =>
      assertProductAnalyticsEnv({ POSTHOG_PROJECT_ID: 'luna' }),
    ).toThrow(/numeric/);
    expect(() =>
      assertProductAnalyticsEnv({ POSTHOG_APP_HOST: 'http://eu.posthog.com' }),
    ).toThrow(/https/);
    expect(() =>
      assertProductAnalyticsEnv({
        POSTHOG_APP_HOST: 'https://eu.posthog.com/path?x=1',
      }),
    ).toThrow(/bare origin/);
    // Unset is fine: the job reports it instead.
    expect(() => assertProductAnalyticsEnv({ NODE_ENV: 'test' })).not.toThrow();
  });
});
