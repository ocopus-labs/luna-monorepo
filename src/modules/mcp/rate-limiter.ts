import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Per-key request throttling for the MCP endpoint.
 *
 * Split out of `mcp.service.ts` so it can be unit-tested: that file imports the
 * MCP SDK, which is ESM-only and cannot be loaded by the CommonJS Jest
 * transform. Same reason `session-registry.ts` lives beside it.
 */

export const RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * 429 carrying the wait, so the header and the body agree.
 *
 * This used to be a `BadRequestException`. A 400 tells a client its request was
 * malformed, which is the one thing that was not wrong with it — a well-behaved
 * client retries the identical call immediately, and a strict one gives up
 * entirely. Neither backs off, which is the only useful response to a limit.
 *
 * `code` matches the `RATE_LIMITED` entry in `docs/contracts/agent-api.md`.
 */
export class RateLimitedException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(
      {
        code: 'RATE_LIMITED',
        message: `Rate limit exceeded. Retry in ${retryAfterSeconds}s.`,
        retryAfter: retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

interface Window {
  count: number;
  windowStart: number;
}

/**
 * Fixed-window counter, one window per key.
 *
 * Fixed rather than sliding because the limit is a courtesy ceiling on a
 * self-hosted endpoint, not a billing boundary — the burst a window boundary
 * allows is not worth the bookkeeping a sliding window costs.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(private readonly windowMs: number = RATE_LIMIT_WINDOW_MS) {}

  /** Throws `RateLimitedException` once `limit` is exceeded within the window. */
  check(key: string, limit: number, now: number = Date.now()): void {
    let entry = this.windows.get(key);

    if (!entry || now - entry.windowStart > this.windowMs) {
      entry = { count: 0, windowStart: now };
      this.windows.set(key, entry);
    }

    entry.count++;
    if (entry.count > limit) {
      // Always at least 1: a `Retry-After: 0` reads as "go ahead", which is the
      // opposite of what a caller at the very end of a window should do.
      const retryAfter = Math.max(
        1,
        Math.ceil((entry.windowStart + this.windowMs - now) / 1000),
      );
      throw new RateLimitedException(retryAfter);
    }
  }
}
