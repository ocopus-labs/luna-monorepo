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

/** Failed bearer checks allowed per address per window before 429 (BE-KEY-07). */
export const AUTH_FAILURE_LIMIT = 10;

/**
 * Counts failed API-key checks per caller address (BE-KEY-07, AI-16).
 *
 * `/mcp` skips the global throttler (a busy integration makes many calls a
 * minute), so a guessing loop used to reach the key lookup unthrottled. After
 * `limit` failures in a window the address is refused with 429 before any
 * lookup, until the window ends. Successful calls don't count.
 *
 * Process-local, like the per-key limiter: on several instances the effective
 * ceiling is `limit` × instances, still far below anything useful for
 * guessing a 128-bit secret.
 */
export class AuthFailureLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly limit: number = AUTH_FAILURE_LIMIT,
    private readonly windowMs: number = RATE_LIMIT_WINDOW_MS,
    private readonly maxTracked = 10_000,
  ) {}

  /** Throws `RateLimitedException` while `address` is over the limit. */
  assertAllowed(address: string, now: number = Date.now()): void {
    const entry = this.windows.get(address);
    if (!entry || now - entry.windowStart > this.windowMs) return;
    if (entry.count >= this.limit) {
      const retryAfter = Math.max(
        1,
        Math.ceil((entry.windowStart + this.windowMs - now) / 1000),
      );
      throw new RateLimitedException(retryAfter);
    }
  }

  recordFailure(address: string, now: number = Date.now()): void {
    let entry = this.windows.get(address);
    if (!entry || now - entry.windowStart > this.windowMs) {
      if (this.windows.size >= this.maxTracked) this.sweep(now);
      entry = { count: 0, windowStart: now };
      this.windows.set(address, entry);
    }
    entry.count++;
  }

  /** Drop finished windows; if every window is live, drop the oldest half. */
  private sweep(now: number): void {
    for (const [k, w] of this.windows) {
      if (now - w.windowStart > this.windowMs) this.windows.delete(k);
    }
    if (this.windows.size >= this.maxTracked) {
      let n = Math.floor(this.windows.size / 2);
      for (const k of this.windows.keys()) {
        if (n-- <= 0) break;
        this.windows.delete(k);
      }
    }
  }
}
