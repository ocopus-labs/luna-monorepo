import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import Redis from 'ioredis';
import { randomUUID } from 'crypto';
import { SessionCache, staffSessionCache } from 'src/lib/auth/session-cache';
import {
  DeviceRecordCache,
  deviceRecordCache,
} from 'src/lib/auth/device-record-cache';

export const SESSION_CACHE_CHANNEL = 'auth:session-cache:invalidate';
const ALL = '*';
/** Device-cache messages ride the same channel (perf PR 2): `d:<id|*>`. */
const DEVICE_PREFIX = 'd:';

/** The subset of ioredis this service uses, so tests can pass fakes. */
export interface PubSubClient {
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(channel: string): Promise<unknown>;
  on(event: 'message', fn: (channel: string, message: string) => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
  quit(): Promise<unknown>;
}

/**
 * Keeps every instance's staff session cache in step: a local invalidation
 * (a session or user write) is published on Redis, and invalidations from
 * other instances are applied here. Without `REDIS_URL` there is one instance
 * and nothing to sync.
 *
 * If Redis is down, remote instances keep a revoked session for at most the
 * cache TTL (`AUTH_SESSION_CACHE_TTL_MS`, 15 s by default).
 */
@Injectable()
export class SessionCacheSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionCacheSyncService.name);
  private readonly origin = randomUUID();
  private pub: PubSubClient | null = null;
  private sub: PubSubClient | null = null;

  /** Overridable in tests. */
  cache: SessionCache = staffSessionCache;
  devices: DeviceRecordCache = deviceRecordCache;
  createClient: (() => PubSubClient) | null = null;

  async onModuleInit(): Promise<void> {
    if (!this.cache.enabled && !this.devices.enabled) return;
    const url = process.env.REDIS_URL;
    const make: (() => PubSubClient) | null =
      this.createClient ??
      (url ? () => new Redis(url, { maxRetriesPerRequest: 1 }) : null);
    if (!make) return;

    this.pub = make();
    this.sub = make();
    const onError = (err: Error) =>
      this.logger.warn(`session cache sync: ${err.message}`);
    this.pub.on('error', onError);
    this.sub.on('error', onError);
    this.sub.on('message', (channel, message) =>
      this.onMessage(channel, message),
    );
    try {
      await this.sub.subscribe(SESSION_CACHE_CHANNEL);
    } catch (err) {
      this.logger.warn(
        `session cache sync: subscribe failed (${(err as Error).message}); ` +
          'cached sessions fall back to the TTL across instances',
      );
    }
    this.cache.onInvalidate = (userId) => this.publish(userId ?? ALL);
    this.devices.onInvalidate = (deviceId) =>
      this.publish(`${DEVICE_PREFIX}${deviceId ?? ALL}`);
  }

  async onModuleDestroy(): Promise<void> {
    this.cache.onInvalidate = null;
    this.devices.onInvalidate = null;
    await Promise.all(
      [this.pub, this.sub].map((c) => c?.quit().catch(() => undefined)),
    );
    this.pub = this.sub = null;
  }

  /** Message format: `<origin> <userId|*>`, or `<origin> d:<deviceId|*>`. */
  private publish(target: string): void {
    this.pub
      ?.publish(SESSION_CACHE_CHANNEL, `${this.origin} ${target}`)
      .catch((err: Error) =>
        this.logger.warn(`session cache sync: publish failed: ${err.message}`),
      );
  }

  onMessage(channel: string, message: string): void {
    if (channel !== SESSION_CACHE_CHANNEL) return;
    const space = message.indexOf(' ');
    if (space < 0) return;
    const origin = message.slice(0, space);
    const target = message.slice(space + 1);
    if (origin === this.origin || !target) return;
    if (target.startsWith(DEVICE_PREFIX)) {
      const id = target.slice(DEVICE_PREFIX.length);
      if (id) this.devices.invalidate(id === ALL ? null : id, false);
      return;
    }
    this.cache.invalidate(target === ALL ? null : target, false);
  }
}
