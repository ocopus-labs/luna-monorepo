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
  /**
   * Count only the requests this returns true for (ORD-3b: `POST …/orders`
   * is limited only when it carries `settle`, i.e. when money moves). Runs on
   * the parsed body, before validation; a request it skips costs nothing.
   */
  when?: (req: ActorThrottleRequest) => boolean;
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
  body?: unknown;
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
    if (options.when && !options.when(req)) return true;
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
 * The money-moving writes: a payment, a split payment and an instant sale
 * (ORD-3b) all share the `payments` bucket, so a client can't double its
 * budget by alternating between them. Double charges are prevented by the
 * idempotency key, not by this.
 *
 * - `short` 4 / 2 s: the worst honest burst is two tender legs posted back to
 *   back, each retried once after a dropped response (the retry is a cheap
 *   409 on the idempotency key, but it still counts).
 * - `medium` 15 / 10 s: a fast cashier closes a bill every ~3 s (3-4 per 10 s,
 *   ~8 with split legs); a manager settling a stack of tabs at close clicks
 *   through about one a second. A client looping on the endpoint is held to
 *   1.5/s.
 * - `long` 60 / 60 s: a payment every second for a whole minute is beyond any
 *   person at a till, so this only ever stops a runaway client.
 *
 * The global per-IP tiers (15/1s, 100/10s, 300/60s) still apply first, as the
 * outer bound for the restaurant's address.
 */
export const PAYMENT_WRITE_THROTTLE: ActorThrottleOptions = {
  scope: 'payments',
  limits: {
    short: { ttl: 2_000, limit: 4 },
    medium: { ttl: 10_000, limit: 15 },
    long: { ttl: 60_000, limit: 60 },
  },
};

/** The request body carries an instant sale's `settle` (ORD-3). */
export function carriesSettle(req: ActorThrottleRequest): boolean {
  const body = req.body;
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { settle?: unknown }).settle != null
  );
}

/**
 * ORD-3b: `POST …/orders` with `settle` records payments, so it is limited
 * like one, in the same `payments` bucket. A plain create (no `settle`) is
 * not counted here; the global per-IP tiers still bound it.
 */
export const INSTANT_SALE_THROTTLE: ActorThrottleOptions = {
  ...PAYMENT_WRITE_THROTTLE,
  when: carriesSettle,
};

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
