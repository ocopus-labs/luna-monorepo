import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getStorageToken, type ThrottlerStorage } from '@nestjs/throttler';
import {
  resolveClientIp,
  type IpBearingRequest,
} from '../utils/client-ip.util';

/**
 * Rate limits keyed on the signed-in staff member and the business, not the
 * client IP.
 *
 * The global `CodedThrottlerGuard` buckets by client IP, which is the right
 * identity for anonymous traffic but the wrong one for a till: every till in a
 * restaurant sits behind the same NAT address, so a tight per-IP limit on a
 * staff route throttles cashiers against each other (load benchmark bug #4: a
 * 1-per-2s payment limit 429'd 1.5–10 % of cash payments with only two tills).
 *
 * This guard is applied per route with `@ActorThrottle(...)`. Route guards run
 * after every global guard, so by the time it runs `AuthGuard` has attached
 * `request.user` and `BusinessAccessGuard` has verified the user's membership
 * of `:businessId`, which makes `userId:businessId` a trustworthy key a client
 * can't rotate. The global per-IP tiers still apply first as the outer bound.
 *
 * Counters go through the same `ThrottlerStorage` as the global throttler
 * (Redis when `REDIS_URL` is set, so limits hold across instances; it fails
 * open on a Redis outage, like the global limiter). The 429 matches the global
 * one: `code: 'RATE_LIMITED'` plus `Retry-After`.
 */

export interface ActorThrottleLimit {
  /** Window length in milliseconds. */
  ttl: number;
  /** Requests allowed per window, per user and business. */
  limit: number;
}

export interface ActorThrottleOptions {
  /**
   * Bucket name. Routes that share a scope share counters, so a client can't
   * double its budget by alternating between them (e.g. single and split
   * payments both count as `payments`).
   */
  scope: string;
  /** Named windows; every one must have room for the request to pass. */
  limits: Record<string, ActorThrottleLimit>;
  /**
   * Who is counted: the signed-in user (default), or the verified device
   * (OFF-03a: the offline sync batch is one budget per till, whoever is
   * signed in; a request without a verified device falls back to the user).
   */
  by?: 'actor' | 'device';
}

/** `device:<id>:biz:<businessId>` for a verified device, else the actor key. */
export function deviceThrottleTracker(
  req: ActorThrottleRequest & { ocopusDevice?: { id?: unknown } | null },
): string {
  const deviceId = req.ocopusDevice?.id;
  const businessId = req.params?.businessId ?? '-';
  if (typeof deviceId === 'string' && deviceId !== '') {
    return `device:${deviceId}:biz:${businessId}`;
  }
  return actorThrottleTracker(req);
}

export const ACTOR_THROTTLE_KEY = 'ocopus:actor-throttle';

/**
 * The actor a request is counted against: `user:<id>:biz:<businessId>`.
 * Falls back to the client IP when there is no user (only reachable if the
 * route were public), so an anonymous caller never gets a bucket per request.
 */
export interface ActorThrottleRequest extends IpBearingRequest {
  user?: { id?: unknown } | null;
  params?: Record<string, string | undefined>;
}

export function actorThrottleTracker(req: ActorThrottleRequest): string {
  const userId = req.user?.id;
  const businessId = req.params?.businessId ?? '-';
  if (typeof userId === 'string' && userId !== '') {
    return `user:${userId}:biz:${businessId}`;
  }
  const ip = resolveClientIp(req) ?? req.ip ?? 'unknown';
  return `ip:${ip}:biz:${businessId}`;
}

@Injectable()
export class ActorThrottlerGuard implements CanActivate {
  constructor(
    @Inject(getStorageToken()) private readonly storage: ThrottlerStorage,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.getAllAndOverride<
      ActorThrottleOptions | undefined
    >(ACTOR_THROTTLE_KEY, [context.getHandler(), context.getClass()]);
    if (!options) return true;

    const req = context.switchToHttp().getRequest<ActorThrottleRequest>();
    const tracker =
      options.by === 'device'
        ? deviceThrottleTracker(req)
        : actorThrottleTracker(req);

    for (const [name, { ttl, limit }] of Object.entries(options.limits)) {
      const throttlerName = `actor-${options.scope}-${name}`;
      const key = `actor-throttle:${options.scope}:${name}:${tracker}`;
      const record = await this.storage.increment(
        key,
        ttl,
        limit,
        ttl,
        throttlerName,
      );
      if (record.isBlocked) {
        this.throwRateLimited(
          context,
          record.timeToBlockExpire || record.timeToExpire,
        );
      }
    }
    return true;
  }

  /** Same body and header as `CodedThrottlerGuard`'s 429. */
  private throwRateLimited(context: ExecutionContext, seconds: number): never {
    // Floor of 1: `Retry-After: 0` reads as "go ahead".
    const retryAfter = Math.max(1, Math.ceil(seconds || 1));
    const response = context.switchToHttp().getResponse<{
      setHeader?: (name: string, value: string) => void;
    }>();
    response?.setHeader?.('Retry-After', String(retryAfter));
    throw new HttpException(
      {
        code: 'RATE_LIMITED',
        message: `Too many requests. Try again in ${retryAfter}s.`,
        retryAfter,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/**
 * Limit a route per signed-in user and business (see `ActorThrottlerGuard`).
 * Use on business-scoped staff routes whose callers share an IP; leave the
 * per-IP `@Throttle` for anonymous routes.
 */
export function ActorThrottle(options: ActorThrottleOptions) {
  return applyDecorators(
    SetMetadata(ACTOR_THROTTLE_KEY, options),
    UseGuards(ActorThrottlerGuard),
  );
}
