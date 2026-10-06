import { Controller, Get } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  HealthCheckResult,
} from '@nestjs/terminus';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { PrismaHealthIndicator } from './prisma.health';
import { RedisHealthIndicator } from './redis.health';

/**
 * Liveness and readiness are deliberately separate:
 *
 * - `/health/live`: "is this process able to answer?". Docker's HEALTHCHECK
 *   uses it. It touches no dependency, so a database or Redis outage never
 *   gets a healthy container marked unhealthy, replaced, or rolled back.
 * - `/health/ready` (and plain `/health`, kept for existing monitors): "should
 *   this instance take traffic?". The database is required. Redis is reported
 *   but can only degrade, never fail, because the app runs without it.
 *
 * Heap and disk thresholds used to live here. They are capacity signals for
 * alerting, not health: a busy-but-fine Node process routinely exceeds a fixed
 * heap number, and failing the check on it just takes capacity away at the
 * moment it is needed.
 */
@Controller('health')
@AllowAnonymous()
export class HealthController {
  constructor(
    private health: HealthCheckService,
    private prismaHealth: PrismaHealthIndicator,
    private redisHealth: RedisHealthIndicator,
  ) {}

  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get()
  @HealthCheck()
  check(): Promise<HealthCheckResult> {
    return this.ready();
  }

  @Get('ready')
  @HealthCheck()
  ready(): Promise<HealthCheckResult> {
    return this.health.check([
      () => this.prismaHealth.isHealthy('database'),
      () => this.redisHealth.isReachableOrDegraded('redis'),
    ]);
  }
}
