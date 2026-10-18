import { Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { OnEvent } from '@nestjs/event-emitter';
import type { Cache } from 'cache-manager';
import { CATALOG_STOCK_STATE_EVENT, TABLE_UPDATED_EVENT } from 'src/lib/events';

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
 *
 * The home (perf PR 2) caches behind the same version, so table and stock
 * events bump it too, and each instance also keeps a synchronous local
 * **generation** per business: an event raised on this instance retires
 * this instance's cached homes before the response that caused it leaves,
 * without waiting for the Redis write.
 */
@Injectable()
export class AnalyticsCacheService {
  private readonly logger = new Logger(AnalyticsCacheService.name);
  /** Per business: bumped synchronously by every event seen here. */
  private readonly generations = new Map<string, number>();
  /**
   * Times `generations` was emptied (bounded memory). Part of every
   * generation, so a business's counter starting again from 0 can never
   * match a key made before the reset.
   */
  private resets = 0;
  /**
   * Per business: the version write in flight, and whether an event came
   * in after it started (perf PR 2 coalescing, see {@link bump}).
   */
  private readonly bumps = new Map<
    string,
    { running: Promise<void>; again: boolean }
  >();

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  async version(restaurantId: string): Promise<string> {
    try {
      return (await this.cache.get<string>(versionKey(restaurantId))) ?? '0';
    } catch {
      return 'x';
    }
  }

  /** This instance's generation for the business (see the class doc). */
  localGeneration(restaurantId: string): string {
    return `${this.resets}.${this.generations.get(restaurantId) ?? 0}`;
  }

  /**
   * Invalidate every cached range figure (and home) of one business.
   *
   * Coalesced without losing a write (perf PR 2): a burst of events (one
   * order write raises created + status + money events) shares one Redis
   * write. While a write is in flight, later events only mark it; when it
   * lands, one more write runs if anything came in meanwhile. So every
   * event is followed by a version write that STARTED after it (a reader
   * that misses that write misses it by one round-trip, not a window), and
   * a burst of N events costs at most two writes. The local generation
   * moves on every event, synchronously.
   */
  async bump(restaurantId: string): Promise<void> {
    if (
      this.generations.size >= 50_000 &&
      !this.generations.has(restaurantId)
    ) {
      this.generations.clear();
      this.resets += 1;
    }
    this.generations.set(
      restaurantId,
      (this.generations.get(restaurantId) ?? 0) + 1,
    );
    const inFlight = this.bumps.get(restaurantId);
    if (inFlight) {
      inFlight.again = true;
      return inFlight.running;
    }
    const state = { running: Promise.resolve(), again: false };
    state.running = (async () => {
      try {
        do {
          state.again = false;
          await this.writeVersion(restaurantId);
        } while (state.again);
      } finally {
        this.bumps.delete(restaurantId);
      }
    })();
    this.bumps.set(restaurantId, state);
    return state.running;
  }

  private async writeVersion(restaurantId: string): Promise<void> {
    try {
      // A fresh, unique value (not an increment): concurrent bumps from two
      // instances can't collapse into one, and a lost bump is bounded by
      // the entries' TTL.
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
    const id = businessIdOf(event);
    if (id) await this.bump(id);
  }

  /** The home's table line (perf PR 2). */
  @OnEvent(TABLE_UPDATED_EVENT)
  async onTableEvent(event: unknown): Promise<void> {
    const id = businessIdOf(event);
    if (id) await this.bump(id);
  }

  /** The home's low-stock line follows stock states (perf PR 2). */
  @OnEvent(CATALOG_STOCK_STATE_EVENT)
  async onStockEvent(event: unknown): Promise<void> {
    const id = businessIdOf(event);
    if (id) await this.bump(id);
  }
}

function businessIdOf(event: unknown): string | undefined {
  if (!event || typeof event !== 'object') return undefined;
  const e = event as { businessId?: unknown; restaurantId?: unknown };
  const id = e.businessId ?? e.restaurantId;
  return typeof id === 'string' && id ? id : undefined;
}
