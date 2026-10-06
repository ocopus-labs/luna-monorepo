import { HealthCheckError, HealthCheckService } from '@nestjs/terminus';
import { HealthController } from './health.controller';
import { PrismaHealthIndicator } from './prisma.health';
import { RedisHealthIndicator } from './redis.health';

describe('HealthController', () => {
  const redis = new RedisHealthIndicator();
  const prismaIsHealthy = jest.fn();
  const prisma = {
    isHealthy: prismaIsHealthy,
  } as unknown as PrismaHealthIndicator;
  // Run the indicator thunks the way terminus does, surfacing a throw as a
  // failed check.
  const health = {
    check: jest.fn(async (indicators: Array<() => Promise<object>>) => {
      const results = await Promise.all(indicators.map((fn) => fn()));
      const details = Object.assign({}, ...results) as Record<string, unknown>;
      return { status: 'ok', details };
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
    jest.spyOn(redis, 'isHealthy').mockRejectedValue(
      new HealthCheckError('Redis check failed', {
        redis: { status: 'down', message: 'connect ECONNREFUSED' },
      }),
    );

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
    prismaIsHealthy.mockRejectedValue(
      new HealthCheckError('Database check failed', {
        database: { status: 'down' },
      }),
    );
    jest.spyOn(redis, 'isHealthy').mockResolvedValue({
      redis: { status: 'up' },
    });

    await expect(controller.ready()).rejects.toBeInstanceOf(HealthCheckError);
  });
});
