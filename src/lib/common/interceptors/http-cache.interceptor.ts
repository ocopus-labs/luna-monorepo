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
    const request = context.switchToHttp().getRequest();
    const response = context.switchToHttp().getResponse();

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

    // Build cache key from URL + query params
    const cacheKey = `http:${request.originalUrl || request.url}`;

    // Check cache
    const cached = await this.cacheManager.get(cacheKey);
    if (cached) {
      response.setHeader(
        'Cache-Control',
        `public, max-age=${ttl}, stale-while-revalidate=${Math.floor(ttl / 2)}`,
      );
      response.setHeader('X-Cache', 'HIT');
      return of(cached);
    }

    // Cache miss — execute handler and cache result
    return next.handle().pipe(
      tap(async (data) => {
        response.setHeader(
          'Cache-Control',
          `public, max-age=${ttl}, stale-while-revalidate=${Math.floor(ttl / 2)}`,
        );
        response.setHeader('X-Cache', 'MISS');
        await this.cacheManager.set(cacheKey, data, ttl * 1000);
      }),
    );
  }
}
