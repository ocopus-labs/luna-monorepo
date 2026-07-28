import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import type { ExecutionContext } from '@nestjs/common';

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
 */
@Injectable()
export class CodedThrottlerGuard extends ThrottlerGuard {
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
