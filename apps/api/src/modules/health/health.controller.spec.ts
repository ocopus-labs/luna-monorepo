import { ServiceUnavailableException } from '@nestjs/common';
import { HealthCheckService, HealthIndicatorService } from '@nestjs/terminus';
import { HealthController } from './health.controller';
import { PrismaHealthIndicator } from './prisma.health';
import { RedisHealthIndicator } from './redis.health';

describe('HealthController', () => {
  const redis = new RedisHealthIndicator(new HealthIndicatorService());
  const prismaIsHealthy = jest.fn();
  const prisma = {
    isHealthy: prismaIsHealthy,
  } as unknown as PrismaHealthIndicator;
  // Run the indicator thunks the way terminus 12 does: any `down` result
  // fails the whole check with a 503.
  const health = {
    check: jest.fn(async (indicators: Array<() => Promise<object>>) => {
      const results = await Promise.all(indicators.map((fn) => fn()));
      const details = Object.assign({}, ...results) as Record<
        string,
        { status: string }
      >;
      const failed = Object.values(details).some((d) => d.status === 'down');
      const result = { status: failed ? 'error' : 'ok', details };
      if (failed) throw new ServiceUnavailableException(result);
      return result;
    }),
  } as unknown as HealthCheckService;
  const controller = new HealthController(health, prisma, redis);

  afterEach(() => jest.restoreAllMocks());

  it('liveness touches no dependency', () => {
    expect(controller.live()).toEqual({ status: 'ok' });
    expect(prismaIsHealthy).not.toHaveBeenCalled();
  });

  it('readiness stays up when Redis is down, flagging it as degraded', async () => {
    prismaIsHealthy.mockResolvedValue({
      database: { status: 'up' },
    });
    jest.spyOn(redis, 'isHealthy').mockResolvedValue({
      redis: { status: 'down', message: 'connect ECONNREFUSED' },
    });

    const result = await controller.ready();

    expect(result.details).toEqual({
      database: { status: 'up' },
      redis: {
        status: 'up',
        degraded: true,
        message: 'connect ECONNREFUSED',
      },
    });
  });

  it('readiness fails when the database is down', async () => {
    prismaIsHealthy.mockResolvedValue({
      database: { status: 'down' },
    });
    jest.spyOn(redis, 'isHealthy').mockResolvedValue({
      redis: { status: 'up' },
    });

    await expect(controller.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

describe('PrismaHealthIndicator', () => {
  const service = new HealthIndicatorService();

  it('reports up when the ping succeeds', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([1]) };
    const indicator = new PrismaHealthIndicator(prisma as never, service);

    await expect(indicator.isHealthy('database')).resolves.toEqual({
      database: { status: 'up' },
    });
  });

  it('reports down (instead of throwing) when the ping fails', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error('db unreachable')),
    };
    const indicator = new PrismaHealthIndicator(prisma as never, service);

    await expect(indicator.isHealthy('database')).resolves.toEqual({
      database: { status: 'down', message: 'db unreachable' },
    });
  });
});
