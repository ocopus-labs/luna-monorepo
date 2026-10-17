import {
  PoolProbe,
  dbFanoutLimit,
  limitConcurrency,
  poolProbeOptions,
  prismaQueryLogEnabled,
  resolvePoolConfig,
  resolvePoolMax,
} from './index';

describe('resolvePoolConfig', () => {
  it('defaults: 20 max, 2 min, 60 s idle, 5 s connect/wait, 30 min lifetime, keepalive, a per-process name', () => {
    const cfg = resolvePoolConfig({ DATABASE_URL: 'postgres://x/db' }, 4242);
    expect(cfg).toEqual({
      connectionString: 'postgres://x/db',
      max: 20,
      min: 2,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 5_000,
      maxLifetimeSeconds: 1_800,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      application_name: 'luna-api-4242',
    });
  });

  it('takes env overrides and ignores nonsense', () => {
    const cfg = resolvePoolConfig(
      {
        DATABASE_POOL_MAX: '13',
        DATABASE_POOL_MIN: '40',
        DATABASE_POOL_IDLE_MS: '30000',
        DATABASE_POOL_CONNECT_TIMEOUT_MS: 'soon',
        DATABASE_POOL_MAX_LIFETIME_S: '0',
      },
      1,
    );
    expect(cfg.max).toBe(13);
    expect(cfg.min).toBe(13); // never above max
    expect(cfg.idleTimeoutMillis).toBe(30_000);
    expect(cfg.connectionTimeoutMillis).toBe(5_000);
    expect(cfg.maxLifetimeSeconds).toBe(0);
  });

  it('resolvePoolMax defaults to 20 and accepts a positive integer', () => {
    expect(resolvePoolMax(undefined)).toBe(20);
    expect(resolvePoolMax('8')).toBe(8);
    expect(resolvePoolMax('0')).toBe(20);
    expect(resolvePoolMax('4.5')).toBe(20);
  });
});

describe('prismaQueryLogEnabled', () => {
  it('is off unless PRISMA_LOG_QUERIES is 1/true, whatever NODE_ENV says', () => {
    expect(prismaQueryLogEnabled({ NODE_ENV: 'development' })).toBe(false);
    expect(prismaQueryLogEnabled({ NODE_ENV: 'test' })).toBe(false);
    expect(prismaQueryLogEnabled({ PRISMA_LOG_QUERIES: '0' })).toBe(false);
    expect(prismaQueryLogEnabled({ PRISMA_LOG_QUERIES: 'yes' })).toBe(false);
    expect(prismaQueryLogEnabled({ PRISMA_LOG_QUERIES: '1' })).toBe(true);
    expect(
      prismaQueryLogEnabled({
        PRISMA_LOG_QUERIES: 'TRUE',
        NODE_ENV: 'production',
      }),
    ).toBe(true);
  });
});

describe('limitConcurrency', () => {
  const tick = () => new Promise((r) => setImmediate(r));

  it('runs at most N tasks at once and keeps results in their own slots', async () => {
    const run = limitConcurrency(2);
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const task = (v: number) => () =>
      new Promise<number>((resolve) => {
        active++;
        peak = Math.max(peak, active);
        releases.push(() => {
          active--;
          resolve(v);
        });
      });
    const all = Promise.all([1, 2, 3, 4, 5].map((v) => run(task(v))));
    await tick();
    expect(active).toBe(2);
    while (releases.length) {
      releases.shift()();
      await tick();
    }
    expect(await all).toEqual([1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
  });

  it('a failing task rejects only its own caller and frees its slot', async () => {
    const run = limitConcurrency(1);
    const a = run(() => Promise.reject(new Error('a failed')));
    const b = run(() => 'b');
    const c = run(() => {
      throw new Error('c threw');
    });
    const d = run(() => Promise.resolve('d'));
    await expect(a).rejects.toThrow('a failed');
    await expect(b).resolves.toBe('b');
    await expect(c).rejects.toThrow('c threw');
    await expect(d).resolves.toBe('d');
  });

  it('a queued task runs in the async context of whoever scheduled it', async () => {
    const { AsyncLocalStorage } = await import('node:async_hooks');
    const als = new AsyncLocalStorage<string>();
    const run = limitConcurrency(1);
    let release!: () => void;
    const first = als.run('A', () =>
      run(
        () =>
          new Promise<string>((r) => {
            const store = als.getStore();
            release = () => r(store);
          }),
      ),
    );
    const second = als.run('B', () => run(() => als.getStore()));
    release();
    expect(await first).toBe('A');
    expect(await second).toBe('B');
  });

  it('DB_FANOUT_LIMIT defaults to 4', () => {
    expect(dbFanoutLimit({})).toBe(4);
    expect(dbFanoutLimit({ DB_FANOUT_LIMIT: '6' })).toBe(6);
    expect(dbFanoutLimit({ DB_FANOUT_LIMIT: '0' })).toBe(4);
  });
});

describe('PoolProbe', () => {
  function setup(opts: Partial<ReturnType<typeof poolProbeOptions>> = {}) {
    const listeners: Record<string, Array<() => void>> = {};
    const pool = {
      totalCount: 5,
      idleCount: 3,
      waitingCount: 0,
      on: jest.fn((event: string, l: () => void) => {
        (listeners[event] ??= []).push(l);
      }),
    };
    const logger = {
      log: jest.fn<void, [string]>(),
      warn: jest.fn<void, [string]>(),
    };
    let now = 0;
    const probe = new PoolProbe(
      pool,
      logger,
      {
        ...poolProbeOptions(20, {}),
        intervalMs: 60_000,
        eventLoopThresholdMs: 0,
        ...opts,
      },
      () => now,
    );
    probe.start();
    return {
      pool,
      logger,
      probe,
      emit: (e: string) => listeners[e]?.forEach((l) => l()),
      advance: (ms: number) => (now += ms),
    };
  }

  it('reads the counters, counts new connections per interval, and stays quiet while healthy', () => {
    const { probe, logger, emit } = setup();
    emit('connect');
    emit('connect');
    emit('remove');
    const s = probe.tick();
    expect(s).toMatchObject({
      total: 5,
      idle: 3,
      waiting: 0,
      max: 20,
      connects: 2,
      removes: 1,
    });
    expect(probe.tick().connects).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.log).not.toHaveBeenCalled();
    probe.stop();
  });

  it('warns while callers queue (at most every 10 s), then logs one recovery line', () => {
    const { probe, pool, logger, advance } = setup();
    pool.waitingCount = 25;
    pool.idleCount = 0;
    probe.tick();
    advance(5_000);
    probe.tick();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatch(
      /^pool degraded \{.*"waiting":25/,
    );
    advance(5_000);
    probe.tick();
    expect(logger.warn).toHaveBeenCalledTimes(2);
    pool.waitingCount = 0;
    probe.tick();
    expect(logger.log).toHaveBeenCalledTimes(1);
    expect(logger.log.mock.calls[0][0]).toMatch(/^pool recovered /);
    probe.tick();
    expect(logger.log).toHaveBeenCalledTimes(1);
    probe.stop();
  });

  it('logs every sample with DB_POOL_PROBE_LOG=all, and is off with DB_POOL_PROBE_MS=0', () => {
    const { probe, logger } = setup({ logAll: true });
    probe.tick();
    expect(logger.log.mock.calls[0][0]).toMatch(/^pool sample /);
    probe.stop();
    expect(poolProbeOptions(20, { DB_POOL_PROBE_MS: '0' }).intervalMs).toBe(0);
    expect(poolProbeOptions(20, { DB_POOL_PROBE_LOG: 'all' }).logAll).toBe(
      true,
    );
  });
});
