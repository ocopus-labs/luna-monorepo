import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import {
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerRequest,
} from '@nestjs/throttler';
import type { ExecutionContext } from '@nestjs/common';
import {
  resolveClientIp,
  resolveSocketClientIp,
  type IpBearingRequest,
  type SocketHandshakeLike,
} from '../utils/client-ip.util';

/**
 * Per-handler limits for Socket.IO messages, keyed by throttler name.
 *
 * A socket message is not an HTTP request: a screen sends one `join:business`
 * per connect, and after a deploy or a network blip every screen at a site
 * reconnects at once from the same NAT address. The HTTP tiers (15/1 s) would
 * refuse a site with more than 15 screens, so sockets get a ceiling that a
 * whole kitchen, floor and bar reconnecting together never reaches, while a
 * single address still cannot hammer the membership lookup behind a join
 * without bound. A gateway that wants something else says so with
 * `@Throttle(...)`, which wins over these.
 */
export const WS_THROTTLE_LIMITS: Readonly<Record<string, number>> = {
  short: 60,
  medium: 300,
  long: 1200,
};

/** `@nestjs/throttler`'s route-override metadata key (not exported). */
const THROTTLER_LIMIT = 'THROTTLER:LIMIT';

/** Headers are meaningless on a socket; the base guard writes them here. */
const NO_HEADERS = Object.freeze({});

interface SocketLike {
  id?: string;
  handshake?: SocketHandshakeLike;
}

/**
 * The platform rate limiter, answering with a code clients can switch on.
 *
 * `ThrottlerGuard` throws a `ThrottlerException` whose response body is a bare
 * string, so `AllExceptionsFilter` has no `code` to attach. Every 429 therefore
 * arrived at the UI indistinguishable from an unknown failure and fell through
 * to "something went wrong, try again" — advice that is actively wrong, since
 * retrying immediately is what got them throttled.
 *
 * `docs/contracts/agent-api.md` promises `RATE_LIMITED` with `Retry-After`.
 * This is what makes that true. It applies platform-wide, not just to the
 * assistant — nothing else was setting `Retry-After` either.
 *
 * It is a global guard, so it also runs on every Socket.IO `@SubscribeMessage`
 * handler. There the "request" is the socket, which has no `ip`: the tracker
 * used to fall back to the literal `'unknown'`, putting every socket message
 * on the platform into one 15/s bucket (benchmark bug #1). Sockets are now
 * keyed on the handshake's client IP (same TRUST_PROXY / CF-Connecting-IP
 * rules as HTTP), get {@link WS_THROTTLE_LIMITS}, and are refused with a
 * `WsException` carrying `RATE_LIMITED`.
 */
@Injectable()
export class CodedThrottlerGuard extends ThrottlerGuard {
  /**
   * An HTTP request with no address at all — not even a socket peer, which
   * only happens once the client has gone — is let through instead of being
   * pooled with every other such request under one shared key.
   */
  protected shouldSkip(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return Promise.resolve(false);
    const req = context.switchToHttp().getRequest<Record<string, any>>();
    return Promise.resolve(httpTracker(req) === null);
  }

  /**
   * In a ws context `switchToHttp()` would hand back the socket and the
   * message payload; make the "request" the socket explicitly and give the
   * header writes a sink, so a payload is never treated as a response.
   */
  protected getRequestResponse(context: ExecutionContext): {
    req: Record<string, any>;
    res: Record<string, any>;
  } {
    if (context.getType() === 'ws') {
      return {
        req: context.switchToWs().getClient<Record<string, any>>(),
        res: NO_HEADERS,
      };
    }
    return super.getRequestResponse(context);
  }

  protected handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    const { context, throttler } = requestProps;
    if (context.getType() !== 'ws') return super.handleRequest(requestProps);

    const name = throttler.name ?? 'default';
    const explicit = this.reflector.getAllAndOverride<unknown>(
      THROTTLER_LIMIT + name,
      [context.getHandler(), context.getClass()],
    );
    const wsLimit = WS_THROTTLE_LIMITS[name];
    if (explicit !== undefined || wsLimit === undefined) {
      return super.handleRequest(requestProps);
    }
    return super.handleRequest({ ...requestProps, limit: wsLimit });
  }

  /**
   * Bucket by the same client IP the rest of the app uses (CF-Connecting-IP,
   * then the trust-proxy-resolved `req.ip`), not the raw `req.ip` default, so
   * the throttler, audit logs and OTP limits agree on who the caller is.
   *
   * For a socket, that is the handshake's client IP: every screen behind one
   * NAT shares a bucket, as its HTTP calls do. When no IP can be resolved
   * (loopback with no trust-proxy boundary) the socket is its own bucket —
   * weaker, since a reconnect starts afresh, but never one key shared by
   * every caller on the platform.
   */
  protected getTracker(
    req: Record<string, any>,
    context?: ExecutionContext,
  ): Promise<string> {
    if (context?.getType() === 'ws') {
      return Promise.resolve(wsTracker(req as SocketLike));
    }
    // shouldSkip() has already let address-less requests through.
    return Promise.resolve(httpTracker(req) ?? 'unresolved');
  }

  protected throwThrottlingException(
    context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    // `timeToExpire` is seconds until the window rolls over. Floor of 1: a
    // `Retry-After: 0` reads as "go ahead", which is the opposite instruction.
    const retryAfter = Math.max(
      1,
      Math.ceil(throttlerLimitDetail?.timeToExpire ?? 1),
    );
    const body = {
      code: 'RATE_LIMITED',
      message: `Too many requests. Try again in ${retryAfter}s.`,
      retryAfter,
    };

    // An HttpException on a socket reaches the client as a codeless
    // "Internal server error" and is never logged; a WsException with an
    // object body is emitted to the client as-is.
    if (context.getType() === 'ws') throw new WsException(body);

    const response = context.switchToHttp().getResponse<{
      setHeader?: (name: string, value: string) => void;
    }>();
    response?.setHeader?.('Retry-After', String(retryAfter));

    throw new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
  }
}

/**
 * A route-level `getTracker` for `@Throttle({ name: { …, getTracker } })`:
 * counts the client IP **and** one route param together, as
 * `<ip>|<param>:<value>`. For anonymous screens that share an IP but each
 * watch one business (the public order board, keyed on `:slug`): one
 * restaurant's board can't use up another's budget on the same network.
 * The value is folded to lower case and bounded so a caller can't mint
 * buckets by changing case; the global tiers a route doesn't override stay
 * keyed on the IP alone, so they remain the outer bound.
 *
 * @manifestValue "ip+route-param"
 */
export function ipAndParamTracker(param: string) {
  return (req: Record<string, any>): Promise<string> => {
    const ip = httpTracker(req as IpBearingRequest) ?? 'unresolved';
    const raw = (req.params as Record<string, unknown> | undefined)?.[param];
    const value =
      typeof raw === 'string' ? raw.toLowerCase().slice(0, 120) : '-';
    return Promise.resolve(`${ip}|${param}:${value}`);
  };
}

/** A device id a public screen may send: a uuid-like token, nothing else. */
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Like {@link ipAndParamTracker}, plus a per-device id from a request header,
 * as `<ip>|<param>:<value>|device:<id>`. For the public order board: several
 * TVs for one restaurant behind one NAT address each get their own budget, so
 * a third screen doesn't push the first two into 429s. A missing or malformed
 * id falls back to `<ip>|<param>:<value>`. A caller can mint ids to get more
 * buckets, so the global per-IP tiers (300/min) a route doesn't override stay
 * the backstop.
 *
 * @manifestValue "ip+route-param+device"
 */
export function ipParamAndDeviceTracker(param: string, header: string) {
  const base = ipAndParamTracker(param);
  const name = header.toLowerCase();
  return async (req: Record<string, any>): Promise<string> => {
    const key = await base(req);
    const raw = (req.headers as Record<string, unknown> | undefined)?.[name];
    const id = Array.isArray(raw) ? raw[0] : raw;
    return typeof id === 'string' && DEVICE_ID_RE.test(id)
      ? `${key}|device:${id}`
      : key;
  };
}

/** The HTTP caller's IP, or `null` when the request carries no address at all. */
function httpTracker(req: IpBearingRequest): string | null {
  return resolveClientIp(req) ?? req.ip ?? req.socket?.remoteAddress ?? null;
}

/** Resolved once per socket: the handshake cannot change after connect. */
const socketTrackers = new WeakMap<object, string>();

function wsTracker(client: SocketLike): string {
  const cached = socketTrackers.get(client);
  if (cached) return cached;
  const ip = resolveSocketClientIp(client.handshake);
  const tracker = ip ? `ws-ip:${ip}` : `ws-socket:${client.id ?? 'anon'}`;
  socketTrackers.set(client, tracker);
  return tracker;
}
