import { Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  HealthIndicatorResult,
  HealthIndicatorService,
} from '@nestjs/terminus';
import Redis from 'ioredis';
import { withTimeout } from './with-timeout';

/**
 * Redis reachability for /health. Uses its own lazily-opened connection with
 * no offline queue, so a Redis outage fails the check within the timeout
 * instead of queueing the PING. Reports "not configured" (healthy) when
 * REDIS_URL is unset, which is the supported single-instance dev setup.
 */
@Injectable()
export class RedisHealthIndicator implements OnModuleDestroy {
  private client: Redis | null = null;

  constructor(
    private readonly healthIndicatorService: HealthIndicatorService,
  ) {}

  private getClient(): Redis | null {
    const url = process.env.REDIS_URL;
    if (!url) return null;
    if (!this.client) {
      this.client = new Redis(url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: 2000,
        connectionName: 'health',
      });
      this.client.on('error', () => {
        // Surfaced by the check itself; avoid unhandled 'error' events.
      });
    }
    return this.client;
  }

  /** Reports `down` (rather than throwing) on failure; see PrismaHealthIndicator. */
  async isHealthy(
    key: string,
    timeoutMs = 2000,
  ): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key);
    const client = this.getClient();
    if (!client) return indicator.up({ configured: false });

    try {
      if (client.status === 'wait' || client.status === 'end') {
        await withTimeout(client.connect(), timeoutMs, 'Redis connect');
      }
      await withTimeout(client.ping(), timeoutMs, 'Redis ping');
      return indicator.up();
    } catch (error) {
      return indicator.down({ message: (error as Error).message });
    }
  }

  /**
   * Readiness flavour: never fails. The app keeps serving without Redis (the
   * cache and throttler fail open), so a Redis blip must not mark every
   * instance unready at once and take the whole service out of rotation.
   * Reports `degraded: true` instead, for monitoring to alert on.
   */
  async isReachableOrDegraded(
    key: string,
    timeoutMs = 2000,
  ): Promise<HealthIndicatorResult> {
    let result: HealthIndicatorResult;
    try {
      result = await this.isHealthy(key, timeoutMs);
    } catch (error) {
      result = { [key]: { status: 'down', message: (error as Error).message } };
    }
    if (result[key]?.status !== 'down') return result;
    return this.healthIndicatorService.check(key).up({
      degraded: true,
      message: result[key]?.message as string | undefined,
    });
  }

  onModuleDestroy(): void {
    this.client?.disconnect();
    this.client = null;
  }
}
