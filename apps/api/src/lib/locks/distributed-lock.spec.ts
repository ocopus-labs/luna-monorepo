import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  CronLock,
  DistributedLock,
  LockRedisClient,
  setCronLockForTests,
} from './distributed-lock';

// The metadata key @Cron() writes. @nestjs/schedule 12 exports only its root
// entry, so its `dist/schedule.constants` can no longer be imported.
const SCHEDULE_CRON_OPTIONS = 'SCHEDULE_CRON_OPTIONS';

/**
 * In-memory stand-in for the ioredis calls the lock makes: SET … PX … NX and
 * the two compare-and-act Lua scripts (told apart by the command they run).
 * Several DistributedLock instances sharing one FakeRedis model several app
 * instances sharing one Redis.
 */
class FakeRedis implements LockRedisClient {
  store = new Map<string, { value: string; expiresAt: number }>();
  failSet = false;

  private live(key: string) {
    const entry = this.store.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  set(key: string, value: string, _px: 'PX', ttlMs: number) {
    if (this.failSet) return Promise.reject(new Error('connection refused'));
    if (this.live(key)) return Promise.resolve(null);
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
    return Promise.resolve('OK');
  }

  eval(script: string, _numKeys: number, ...args: (string | number)[]) {
    const [key, token, ttl] = args as [string, string, number?];
    const entry = this.live(key);
    if (!entry || entry.value !== token) return Promise.resolve(0);
    if (script.includes("'del'")) {
      this.store.delete(key);
    } else {
      entry.expiresAt = Date.now() + Number(ttl);
    }
    return Promise.resolve(1);
  }
}

/** A prototype method as a plain object, for metadata lookups. */
const methodOf = (cls: { prototype: object }, name: string): object => {
  const descriptor = Object.getOwnPropertyDescriptor(cls.prototype, name);
  return descriptor?.value as object;
};

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe('DistributedLock', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterAll(() => jest.restoreAllMocks());

  describe('with Redis', () => {
    it('lets exactly one of two instances run a tick', async () => {
      const redis = new FakeRedis();
      const a = new DistributedLock(redis);
      const b = new DistributedLock(redis);
      const gate = deferred();
      const job = jest.fn(() => gate.promise);

      const first = a.runExclusive('job', job);
      // Let the first instance's SET complete before the second tries.
      await Promise.resolve();
      const second = await b.runExclusive('job', job);
      gate.resolve();

      expect(second).toEqual({ ran: false, reason: 'locked' });
      expect(await first).toEqual({ ran: true, result: undefined });
      expect(job).toHaveBeenCalledTimes(1);
    });

    it('releases the lease afterwards so the next tick runs', async () => {
      const redis = new FakeRedis();
      const lock = new DistributedLock(redis);

      await lock.runExclusive('job', () => 1);
      const next = await new DistributedLock(redis).runExclusive(
        'job',
        () => 2,
      );

      expect(next).toEqual({ ran: true, result: 2 });
      expect(redis.store.size).toBe(0);
    });

    it('releases the lease when the job throws', async () => {
      const redis = new FakeRedis();
      const lock = new DistributedLock(redis);

      await expect(
        lock.runExclusive('job', () => {
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');

      expect(redis.store.size).toBe(0);
      expect((await lock.runExclusive('job', () => 'ok')).ran).toBe(true);
    });

    it('does not delete a lease another holder has since acquired', async () => {
      const redis = new FakeRedis();
      const lock = new DistributedLock(redis);

      await lock.runExclusive('job', () => {
        // Simulate our lease expiring and another instance taking it.
        const [key] = [...redis.store.keys()];
        redis.store.set(key, {
          value: 'someone-else',
          expiresAt: Date.now() + 60_000,
        });
      });

      expect([...redis.store.values()][0].value).toBe('someone-else');
    });

    it('renews the lease while a long job runs', async () => {
      jest.useFakeTimers();
      try {
        const redis = new FakeRedis();
        const a = new DistributedLock(redis);
        const b = new DistributedLock(redis);
        const gate = deferred();

        const first = a.runExclusive('job', () => gate.promise, {
          ttlMs: 3000,
        });
        await Promise.resolve();

        // Well past the original TTL; the renewal timer (every 1 s) keeps it.
        for (let i = 0; i < 10; i++) {
          jest.advanceTimersByTime(1000);
          await Promise.resolve();
        }
        jest.setSystemTime(Date.now());

        expect((await b.runExclusive('job', () => 'x')).ran).toBe(false);
        gate.resolve();
        await first;
      } finally {
        jest.useRealTimers();
      }
    });

    it('fails closed (skips) when Redis errors on acquire', async () => {
      const redis = new FakeRedis();
      redis.failSet = true;
      const job = jest.fn();

      const outcome = await new DistributedLock(redis).runExclusive('job', job);

      expect(outcome).toEqual({ ran: false, reason: 'error' });
      expect(job).not.toHaveBeenCalled();
    });

    it('scopes locks by name', async () => {
      const redis = new FakeRedis();
      const lock = new DistributedLock(redis);
      const gate = deferred();

      const a = lock.runExclusive('a', () => gate.promise);
      const b = await lock.runExclusive('b', () => 'b');
      gate.resolve();
      await a;

      expect(b).toEqual({ ran: true, result: 'b' });
    });
  });

  describe('without Redis (single instance)', () => {
    it('skips a tick that overlaps a still-running one', async () => {
      const lock = new DistributedLock(null);
      const gate = deferred();
      const job = jest.fn(() => gate.promise);

      const first = lock.runExclusive('job', job);
      const overlap = await lock.runExclusive('job', job);
      gate.resolve();
      await first;

      expect(overlap).toEqual({ ran: false, reason: 'locked' });
      expect(job).toHaveBeenCalledTimes(1);
      expect((await lock.runExclusive('job', job)).ran).toBe(true);
    });
  });
});

describe('@CronLock', () => {
  const CRON_META = 'SCHEDULE_CRON_OPTIONS';

  afterEach(() => setCronLockForTests(null));

  class Jobs {
    calls = 0;
    gate = deferred();

    @CronLock('jobs:run')
    async run(arg: number) {
      this.calls++;
      await this.gate.promise;
      return arg * 2;
    }
  }

  it('runs the method with its `this` and arguments, returning its result', async () => {
    setCronLockForTests(new DistributedLock(null));
    const jobs = new Jobs();
    jobs.gate.resolve();

    await expect(jobs.run(21)).resolves.toBe(42);
    expect(jobs.calls).toBe(1);
  });

  it('skips (resolves undefined) when another instance holds the lock', async () => {
    const redis = new FakeRedis();
    const otherInstance = new DistributedLock(redis);
    setCronLockForTests(new DistributedLock(redis));
    const hold = deferred();
    const held = otherInstance.runExclusive('jobs:run', () => hold.promise);
    await Promise.resolve();

    const jobs = new Jobs();
    jobs.gate.resolve();

    await expect(jobs.run(1)).resolves.toBeUndefined();
    expect(jobs.calls).toBe(0);
    hold.resolve();
    await held;
  });

  it('keeps metadata set by decorators applied before it (e.g. @Cron)', () => {
    const SetMeta: MethodDecorator = (_t, _k, d: PropertyDescriptor) => {
      Reflect.defineMetadata(CRON_META, { cronTime: '* * * * *' }, d.value);
    };
    class WithCron {
      @CronLock('x')
      @SetMeta
      tick() {}
    }

    expect(Reflect.getMetadata(CRON_META, methodOf(WithCron, 'tick'))).toEqual({
      cronTime: '* * * * *',
    });
  });

  it('stays discoverable by @nestjs/schedule in either decorator order', () => {
    class Both {
      @Cron('0 1 * * *')
      @CronLock('a')
      lockBelow() {}

      @CronLock('b')
      @Cron('0 2 * * *')
      lockAbove() {}
    }

    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, methodOf(Both, 'lockBelow')),
    ).toMatchObject({ cronTime: '0 1 * * *' });
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, methodOf(Both, 'lockAbove')),
    ).toMatchObject({ cronTime: '0 2 * * *' });
  });
});
