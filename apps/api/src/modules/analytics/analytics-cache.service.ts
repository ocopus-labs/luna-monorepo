import { Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { OnEvent } from '@nestjs/event-emitter';
import type { Cache } from 'cache-manager';

/** How long a range figure may be served from cache (BE-ANA-11). */
export const ANALYTICS_CACHE_TTL_MS = 60_000;

/** The version key lives longer than any entry it guards. */
const VERSION_TTL_MS = 7 * 86_400_000;

const versionKey = (restaurantId: string) => `anl:ver:${restaurantId}`;

/** Query params in a stable order, empty values dropped. */
function stableParams(params: Record<string, unknown>): string {
  return Object.keys(params)
    .filter(
      (k) => params[k] !== undefined && params[k] !== null && params[k] !== '',
    )
    .sort()
    .map((k) => `${k}=${JSON.stringify(params[k])}`)
    .join('&');
}

/**
 * The range endpoints' cache (analytics-brief BE-ANA-11): 60 s per entry,
 * keyed by business, endpoint, role and the normalised query, behind a
 * per-business **version** that every order and money event bumps. A
 * refund, a cancellation or a new order therefore shows on the next read
 * (the next request misses), while a busy page doesn't recompute the same
 * 30-day aggregate on every navigation. The entry stores its own `asOf`,
 * so a cached response says when its figures were computed.
 *
 * The cache is the app's global one (Redis when `REDIS_URL` is set), so the
 * version is shared across API instances. A cache failure never fails a
 * request: it computes live.
 */
@Injectable()
export class AnalyticsCacheService {
  private readonly logger = new Logger(AnalyticsCacheService.name);

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  async version(restaurantId: string): Promise<string> {
    try {
      return (await this.cache.get<string>(versionKey(restaurantId))) ?? '0';
    } catch {
      return 'x';
    }
  }

  /** Invalidate every cached range figure of one business. */
  async bump(restaurantId: string): Promise<void> {
    try {
      // A fresh, unique value (not an increment): concurrent bumps can't
      // collapse into one, and a lost bump is bounded by the 60 s TTL.
      await this.cache.set(
        versionKey(restaurantId),
        `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        VERSION_TTL_MS,
      );
    } catch (err) {
      this.logger.warn(
        `analytics cache bump failed for ${restaurantId}: ${String(err)}`,
      );
    }
  }

  /**
   * The cached value of `compute()` for this business, endpoint, role and
   * query (explicit `from`/`to` ranges only); computed (and stored for 60 s)
   * on a miss. `compute` receives the
   * time it runs at, which becomes the response's `asOf`.
   */
  async remember<T>(
    restaurantId: string,
    endpoint: string,
    role: string,
    params: Record<string, unknown>,
    compute: (now: Date) => Promise<T>,
  ): Promise<T> {
    // Only explicit `from`/`to` keys are cached: "today" (no range) means a
    // different day after midnight, and the key would not say so.
    if (typeof params.from !== 'string' || typeof params.to !== 'string') {
      return compute(new Date());
    }
    const v = await this.version(restaurantId);
    const key = `anl:${restaurantId}:${v}:${endpoint}:${role || '-'}:${stableParams(params)}`;
    if (v !== 'x') {
      try {
        const hit = await this.cache.get<T>(key);
        if (hit !== undefined && hit !== null) return hit;
      } catch {
        // fall through to a live computation
      }
    }
    const value = await compute(new Date());
    if (v !== 'x') {
      void Promise.resolve(
        this.cache.set(key, value, ANALYTICS_CACHE_TTL_MS),
      ).catch(() => undefined);
    }
    return value;
  }

  /**
   * Every `order.*` domain event (created, completed, status changed, money
   * changed: payment, refund, settlement, void) carries the business id;
   * any of them can move a figure, so each one bumps the version.
   */
  @OnEvent('order.*')
  async onOrderEvent(event: unknown): Promise<void> {
    const id =
      event && typeof event === 'object' && 'businessId' in event
        ? (event as { businessId?: unknown }).businessId
        : undefined;
    if (typeof id === 'string' && id) await this.bump(id);
  }
}
