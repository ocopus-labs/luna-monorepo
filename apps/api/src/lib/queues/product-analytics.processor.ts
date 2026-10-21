import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, Optional } from '@nestjs/common';
import { DelayedError, Job, UnrecoverableError } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { writePlatformAudit } from 'src/lib/billing/platform-audit';
import {
  personDeleteConfig,
  postHogFullyOff,
} from 'src/modules/product-analytics';
import {
  ANALYTICS_PERSON_DELETE,
  PRODUCT_ANALYTICS_ATTEMPTS,
  type PersonDeleteJobData,
} from './product-analytics-job';

/**
 * Erases a staff member from PostHog after their account is erased
 * (PostHog plan PR 6, DPDP s.12(3), GDPR Art. 17). The erasure transaction
 * writes an `analytics.person_delete` outbox row; the poller enqueues it here.
 *
 * PostHog's private API, "Create persons bulk delete"
 * (https://posthog.com/docs/api/persons, checked 2026-10-21):
 *
 *   POST <app host>/api/projects/:project_id/persons/bulk_delete/
 *   Authorization: Bearer <personal API key>   (scope `person:write`)
 *   { "distinct_ids": [...], "delete_events": true, "delete_recordings": true }
 *
 * "You can pass in a maximum of 1000 IDs per call. Only events captured
 * before the request will be deleted. Person records are removed in the
 * background shortly after the request returns" (202, with
 * `persons_found`, `persons_queued_for_deletion`, `deletion_errors`). So a
 * success here means PostHog accepted the deletion; it finishes on their
 * side asynchronously. `persons_found: 0` is a success too: someone who never
 * consented to analytics was never identified, so there is nothing to delete.
 *
 * Only staff are ever identified (distinct id = user id). Guests, storefront
 * customers and website visitors are anonymous (cookieless or
 * `person_profiles: 'never'`) and server events name a business, never a
 * person, so their erasures and business offboarding have nothing to delete
 * here (docs/compliance/posthog.md).
 *
 * PostHog entirely off here (no `POSTHOG_KEY`, `POSTHOG_PERSONAL_API_KEY`
 * or `POSTHOG_PROJECT_ID`): the job completes as a no-op (nothing was ever
 * sent). Partly configured (e.g. capture on, no delete key): a failure.
 *
 * Retries: 5 attempts with exponential backoff (`queues.module.ts`). A 429
 * waits out `Retry-After` without spending an attempt (capped). A missing
 * config or a 4xx other than 408/429 fails at once (retrying can't help).
 * The final failure writes a PII-free `user.analytics_erasure_failed`
 * platform audit row and flags `users.deletion_failure`, like
 * `user.erasure_failed`: never only logged.
 */

export interface ProductAnalyticsProcessorOptions {
  /** Defaults to `process.env`. */
  readonly env?: Record<string, string | undefined>;
  /** Defaults to global `fetch` (specs pass a stub: never the real API). */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export const PRODUCT_ANALYTICS_PROCESSOR_OPTIONS = Symbol(
  'PRODUCT_ANALYTICS_PROCESSOR_OPTIONS',
);

/** 429 deferrals per job before a 429 counts as a failed attempt. */
export const MAX_RATE_LIMIT_DEFERRALS = 10;
/** Longest `Retry-After` honoured; longer ones are clamped. */
export const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;
/** Without a usable `Retry-After`. */
export const DEFAULT_RETRY_AFTER_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

/** The `users.deletion_failure` code of a failed analytics erasure. */
export const ANALYTICS_ERASURE_FAILURE = 'ANALYTICS_ERASURE_FAILED';

/** A failure with a stable reason for the audit row (never a response body). */
export class AnalyticsEraseError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'AnalyticsEraseError';
  }
}

/** `Retry-After` (seconds or an HTTP date) → ms, clamped; null if unusable. */
export function retryAfterMs(
  header: string | null,
  now: number = Date.now(),
): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  let ms: number;
  if (/^\d+$/.test(trimmed)) {
    ms = Number(trimmed) * 1000;
  } else {
    const at = Date.parse(trimmed);
    if (Number.isNaN(at)) return null;
    ms = at - now;
  }
  return Math.min(Math.max(ms, 1000), MAX_RETRY_AFTER_MS);
}

@Processor('product-analytics')
export class ProductAnalyticsProcessor extends WorkerHost {
  private readonly logger = new Logger(ProductAnalyticsProcessor.name);
  private readonly env: Record<string, string | undefined>;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(PRODUCT_ANALYTICS_PROCESSOR_OPTIONS)
    options: ProductAnalyticsProcessorOptions | null = null,
  ) {
    super();
    this.env = options?.env ?? process.env;
    this.fetchFn = options?.fetch ?? ((...args) => fetch(...args));
    this.now = options?.now ?? Date.now;
  }

  async process(job: Job<PersonDeleteJobData>, token?: string): Promise<void> {
    const type = job.data?.type ?? job.name;
    if (type !== ANALYTICS_PERSON_DELETE) {
      this.logger.warn(`Unknown product-analytics job type: ${type}`);
      return;
    }
    const distinctId = job.data.distinctId;
    if (typeof distinctId !== 'string' || !distinctId) {
      throw new UnrecoverableError(
        'analytics.person_delete without a distinctId',
      );
    }

    // PostHog not used by this deployment at all: nothing can have been
    // sent, so there is nothing to delete and nothing has failed. Decided per
    // job, so rows queued before a later config change are still processed
    // correctly then.
    if (postHogFullyOff(this.env)) {
      this.logger.log(
        `PostHog not configured here; nothing to delete for user ${distinctId}`,
      );
      return;
    }

    try {
      const result = await this.deletePerson(distinctId);
      await this.recordSuccess(distinctId, result.personsFound);
    } catch (err) {
      if (err instanceof RateLimited) {
        const deferrals = (job.data.rateLimited ?? 0) + 1;
        if (deferrals <= MAX_RATE_LIMIT_DEFERRALS) {
          await job.updateData({ ...job.data, rateLimited: deferrals });
          await job.moveToDelayed(this.now() + err.delayMs, token);
          this.logger.warn(
            `PostHog rate-limited the person delete for user ${distinctId}; retrying in ${Math.round(err.delayMs / 1000)} s`,
          );
          // Tells BullMQ the job was moved to delayed by hand (no attempt spent).
          throw new DelayedError();
        }
      }
      const unrecoverable =
        err instanceof UnrecoverableError ||
        (err instanceof AnalyticsEraseError && isPermanent(err.reason));
      const attempts = job.opts?.attempts ?? PRODUCT_ANALYTICS_ATTEMPTS;
      const final = unrecoverable || job.attemptsMade + 1 >= attempts;
      const reason = reasonOf(err);
      if (final) {
        await this.recordFailure(distinctId, reason, job.attemptsMade + 1);
        this.logger.error(
          `PostHog person delete for user ${distinctId} failed for good (${reason}): ${(err as Error).message}`,
        );
      } else {
        this.logger.warn(
          `PostHog person delete for user ${distinctId} failed (attempt ${job.attemptsMade + 1}/${attempts}, ${reason}); retrying`,
        );
      }
      if (unrecoverable && !(err instanceof UnrecoverableError)) {
        throw new UnrecoverableError((err as Error).message);
      }
      throw err;
    }
  }

  /** One bulk_delete call for one distinct id. */
  private async deletePerson(
    distinctId: string,
  ): Promise<{ personsFound: number }> {
    const cfg = personDeleteConfig(this.env);
    if ('error' in cfg) {
      throw new AnalyticsEraseError('NOT_CONFIGURED', cfg.error);
    }
    const { appHost, projectId, personalKey } = cfg.config;
    const url = `${appHost}/api/projects/${encodeURIComponent(projectId)}/persons/bulk_delete/`;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${personalKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          distinct_ids: [distinctId],
          delete_events: true,
          delete_recordings: true,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new AnalyticsEraseError(
        'UNREACHABLE',
        `PostHog did not answer: ${err instanceof Error ? err.name : 'error'}`,
      );
    }
    if (res.status === 429) {
      throw new RateLimited(
        retryAfterMs(res.headers.get('retry-after'), this.now()) ??
          DEFAULT_RETRY_AFTER_MS,
      );
    }
    if (!res.ok) {
      throw new AnalyticsEraseError(
        `HTTP_${res.status}`,
        `PostHog answered ${res.status} to persons/bulk_delete`,
      );
    }
    const body = (await res.json().catch(() => ({}))) as {
      persons_found?: unknown;
      deletion_errors?: unknown;
    };
    const errors = Array.isArray(body.deletion_errors)
      ? (body.deletion_errors as unknown[]).filter(
          (e): e is object =>
            !!e && typeof e === 'object' && Object.keys(e).length > 0,
        )
      : [];
    if (errors.length > 0) {
      throw new AnalyticsEraseError(
        'DELETION_ERRORS',
        `PostHog reported ${errors.length} deletion error(s)`,
      );
    }
    return {
      personsFound:
        typeof body.persons_found === 'number' ? body.persons_found : 0,
    };
  }

  private async recordSuccess(
    distinctId: string,
    personsFound: number,
  ): Promise<void> {
    await writePlatformAudit(this.prisma, {
      actorUserId: null,
      action: 'user.analytics_erased',
      targetType: 'user',
      targetId: distinctId,
      after: { provider: 'posthog', personsFound },
    });
  }

  /** Flag + audit row, like `AnonymizationService.flagFailure`. Never throws. */
  private async recordFailure(
    distinctId: string,
    reason: string,
    attempts: number,
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        // Keep an earlier erasure failure (an avatar still to delete): that
        // one has its own retry and clears the flag when it succeeds.
        await tx.user.updateMany({
          where: { id: distinctId, deletionFailure: null },
          data: {
            deletionFailedAt: new Date(this.now()),
            deletionFailure: ANALYTICS_ERASURE_FAILURE,
          },
        });
        await writePlatformAudit(tx, {
          actorUserId: null,
          action: 'user.analytics_erasure_failed',
          targetType: 'user',
          targetId: distinctId,
          after: { provider: 'posthog', reason, attempts },
        });
      });
    } catch (flagErr) {
      this.logger.error(
        `Could not record the failed analytics erasure of user ${distinctId} (${reason}): ${flagErr instanceof Error ? flagErr.name : 'unknown error'}`,
      );
    }
  }
}

class RateLimited extends Error {
  constructor(readonly delayMs: number) {
    super('PostHog answered 429');
    this.name = 'RateLimited';
  }
}

/** A reason retrying can't fix: configuration, auth, a bad request. */
function isPermanent(reason: string): boolean {
  if (reason === 'NOT_CONFIGURED') return true;
  const m = /^HTTP_(\d{3})$/.exec(reason);
  if (!m) return false;
  const status = Number(m[1]);
  return status >= 400 && status < 500 && status !== 408;
}

function reasonOf(err: unknown): string {
  if (err instanceof AnalyticsEraseError) return err.reason;
  if (err instanceof RateLimited) return 'RATE_LIMITED';
  return 'ERROR';
}
