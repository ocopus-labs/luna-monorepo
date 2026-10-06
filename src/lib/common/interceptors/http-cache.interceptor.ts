import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  SetMetadata,
  Inject,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Reflector } from '@nestjs/core';
import { Observable, of, tap } from 'rxjs';
import type { Cache } from 'cache-manager';

export const HTTP_CACHE_TTL_KEY = 'http-cache-ttl';

/**
 * Decorator to enable server-side response caching on a GET endpoint.
 * @param seconds Cache duration in seconds (e.g. 300 = 5 minutes)
 */
export const HttpCacheTTL = (seconds: number) =>
  SetMetadata(HTTP_CACHE_TTL_KEY, seconds);

/** More query params than this and the response is not cached at all. */
export const HTTP_CACHE_MAX_QUERY_PARAMS = 8;
/** Longer normalised keys than this are not cached at all. */
export const HTTP_CACHE_MAX_KEY_LENGTH = 512;

/**
 * Server-side cache for `@HttpCacheTTL` GET handlers.
 *
 * Every decorated route is authenticated tenant data, so the browser-facing
 * header is `private` (never `public`): no shared cache — CDN, corporate proxy,
 * PWA runtime cache keyed by URL — may store it, and `Vary: Cookie,
 * Authorization` keeps a browser from serving one signed-in user's copy to the
 * next (INF-12).
 *
 * The key is the path plus the *normalised* query (sorted, empty values
 * dropped) plus the caller's business role, so `?a=1&b=2` and `?b=2&a=1` share
 * an entry and a future role-filtered handler cannot leak across roles. To keep
 * junk params from minting unbounded keys, a request with more than
 * {@link HTTP_CACHE_MAX_QUERY_PARAMS} params or a key longer than
 * {@link HTTP_CACHE_MAX_KEY_LENGTH} bypasses the cache entirely.
 */
@Injectable()
export class HttpCacheInterceptor implements NestInterceptor {
  constructor(
    private reflector: Reflector,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<any>> {
    const request = context
      .switchToHttp()
      .getRequest<
        Parameters<typeof buildHttpCacheKey>[0] & { method: string }
      >();
    const response = context
      .switchToHttp()
      .getResponse<{ setHeader(name: string, value: string): void }>();

    // Only cache GET requests
    if (request.method !== 'GET') {
      return next.handle();
    }

    const ttl = this.reflector.get<number>(
      HTTP_CACHE_TTL_KEY,
      context.getHandler(),
    );

    // No TTL decorator = no caching
    if (!ttl || ttl <= 0) {
      return next.handle();
    }

    const cacheKey = buildHttpCacheKey(request);
    if (!cacheKey) {
      return next.handle();
    }

    const setHeaders = (status: 'HIT' | 'MISS') => {
      response.setHeader('Cache-Control', `private, max-age=${ttl}`);
      response.setHeader('Vary', 'Cookie, Authorization');
      response.setHeader('X-Cache', status);
    };

    // Check cache
    const cached = await this.cacheManager.get(cacheKey);
    if (cached) {
      setHeaders('HIT');
      return of(cached);
    }

    // Cache miss — execute handler and cache result
    return next.handle().pipe(
      tap((data) => {
        setHeaders('MISS');
        if (data !== undefined) {
          void this.cacheManager.set(cacheKey, data, ttl * 1000);
        }
      }),
    );
  }
}

/**
 * `http:<role>:<path>?<sorted query>`, or `null` when the request should not
 * be cached (too many params / too long).
 */
export function buildHttpCacheKey(request: {
  originalUrl?: string;
  url?: string;
  businessUser?: { role?: string } | null;
}): string | null {
  const raw = request.originalUrl || request.url || '/';
  const url = new URL(raw, 'http://cache.local');

  const params = [...url.searchParams.entries()].filter(([, v]) => v !== '');
  if (params.length > HTTP_CACHE_MAX_QUERY_PARAMS) return null;
  params.sort(([ak, av], [bk, bv]) =>
    ak === bk ? (av < bv ? -1 : av > bv ? 1 : 0) : ak < bk ? -1 : 1,
  );
  const query = new URLSearchParams(params).toString();

  const role = request.businessUser?.role ?? '-';
  const key = `http:${role}:${url.pathname}${query ? `?${query}` : ''}`;
  return key.length > HTTP_CACHE_MAX_KEY_LENGTH ? null : key;
}
