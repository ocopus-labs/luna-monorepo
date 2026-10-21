import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { PostHog, type PostHogOptions } from 'posthog-node';
import {
  productEventProps,
  type ProductEventFrom,
  type ProductEventProps,
} from '@ocopus/domain';
import type {
  ServerErrorReport,
  ServerErrorSink,
} from 'src/lib/common/filters/server-error-report';
import {
  productAnalyticsConfig,
  type ProductAnalyticsConfig,
} from './config/product-analytics.config';

/**
 * The PostHog client, server side (PostHog plan §1.7). Business-level usage
 * statistics, scrubbed 5xx reports and local flag evaluation, with no person:
 * every event's `distinct_id` is `business_<id>` and
 * `$process_person_profile` is false, so nothing on the request path looks up
 * anyone's consent and a withdrawal can't be bypassed from here.
 *
 * Performance rules (the top requirement):
 * - `POSTHOG_KEY` unset: no client is built, so no timers, no sockets; every
 *   method returns at once.
 * - `capture()` only pushes onto the SDK's in-memory queue (flushed in the
 *   background every 10 s or 50 events, at most 1,000 queued, oldest dropped
 *   first). Never `captureImmediate`, never awaited, never inside a
 *   `$transaction`: callers are after-commit `@OnEvent` listeners and the
 *   exception filter.
 * - Flags are evaluated from definitions polled in the background; a request
 *   never waits on the network for them (`ProductFlagsService`).
 *
 * `posthog-node` is imported only under `src/modules/product-analytics/**`
 * (ESLint `no-restricted-imports`).
 */

/** The slice of `PostHog` this module uses (a fake in specs). */
export type ProductAnalyticsClient = Pick<
  PostHog,
  | 'capture'
  | 'captureException'
  | 'shutdown'
  | 'isLocalEvaluationReady'
  | 'getAllFlags'
>;

export interface ProductAnalyticsOptions {
  /** Defaults to `process.env`. */
  readonly env?: Record<string, string | undefined>;
  /** Defaults to a real `PostHog` client. */
  readonly createClient?: (
    config: ProductAnalyticsConfig,
  ) => ProductAnalyticsClient;
  readonly now?: () => number;
}

export const PRODUCT_ANALYTICS_OPTIONS = Symbol('PRODUCT_ANALYTICS_OPTIONS');

/** SDK settings; exported for the spec. */
export const POSTHOG_CLIENT_SETTINGS = {
  flushAt: 50,
  flushInterval: 10_000,
  maxQueueSize: 1_000,
  requestTimeout: 3_000,
  fetchRetryCount: 1,
  featureFlagsPollingInterval: 60_000,
  shutdownTimeoutMs: 3_000,
} as const;

/** Error reports: one per fingerprint per minute, 60 a minute in all. */
export const ERROR_REPORT_LIMITS = {
  windowMs: 60_000,
  total: 60,
  /** Fingerprints remembered at once (oldest forgotten first). */
  maxFingerprints: 1_000,
} as const;

/** `distinct_id` of server events: the business, never a person. */
export const businessDistinctId = (businessId: string) =>
  `business_${businessId}`;
/** `distinct_id` of an error with no verified business. */
export const SERVER_DISTINCT_ID = 'server_api';

export function createPostHogClient(
  config: ProductAnalyticsConfig,
  /** Specs only: a stub `fetch`. */
  testing?: Pick<PostHogOptions, 'fetch'>,
): PostHog {
  const s = POSTHOG_CLIENT_SETTINGS;
  return new PostHog(config.key, {
    ...testing,
    host: config.host,
    flushAt: s.flushAt,
    flushInterval: s.flushInterval,
    maxQueueSize: s.maxQueueSize,
    requestTimeout: s.requestTimeout,
    fetchRetryCount: s.fetchRetryCount,
    disableGeoip: true,
    persistence: 'memory',
    enableExceptionAutocapture: false,
    ...(config.flagsKey
      ? {
          secretKey: config.flagsKey,
          featureFlagsPollingInterval: s.featureFlagsPollingInterval,
          // Never fall back to a `/flags` request.
          strictLocalEvaluation: true,
        }
      : { enableLocalEvaluation: false }),
  });
}

@Injectable()
export class ProductAnalyticsService
  implements OnApplicationShutdown, ServerErrorSink
{
  private readonly logger = new Logger(ProductAnalyticsService.name);
  private readonly client: ProductAnalyticsClient | null;
  /** True when a flags credential is configured. */
  readonly flagsConfigured: boolean;
  private readonly now: () => number;

  private readonly lastReport = new Map<string, number>();
  private windowStart = 0;
  private windowCount = 0;

  constructor(
    @Optional()
    @Inject(PRODUCT_ANALYTICS_OPTIONS)
    options: ProductAnalyticsOptions | null = null,
  ) {
    const opts = options ?? {};
    this.now = opts.now ?? Date.now;
    // Throws on a key under NODE_ENV=test or a non-https host (validateEnv
    // already refused to boot on both; this keeps the rule in specs too).
    const config = productAnalyticsConfig(opts.env ?? process.env);
    this.client = config
      ? (opts.createClient ?? createPostHogClient)(config)
      : null;
    this.flagsConfigured = !!config?.flagsKey;
  }

  /** A client exists (`POSTHOG_KEY` set). */
  get enabled(): boolean {
    return this.client !== null;
  }

  /**
   * Queue a server event about a business. Returns at once; never throws.
   * Only catalog server events, with their declared properties
   * (`productEventProps` drops anything else).
   */
  capture<E extends ProductEventFrom<'server'>>(
    businessId: string,
    event: E,
    props: ProductEventProps<E>,
  ): void {
    const client = this.client;
    if (!client || !businessId) return;
    try {
      const clean = productEventProps(event, props);
      if (!clean) return;
      client.capture({
        distinctId: businessDistinctId(businessId),
        event,
        properties: { ...clean, $process_person_profile: false },
        groups: { business: businessId },
        disableGeoip: true,
      });
    } catch (err) {
      this.logger.debug(`capture ${event} dropped: ${(err as Error).message}`);
    }
  }

  /**
   * `AllExceptionsFilter`'s sink: a scrubbed 5xx report, rate limited (one
   * per fingerprint a minute, 60 a minute in all). Returns at once.
   */
  reportServerError(report: ServerErrorReport): void {
    const client = this.client;
    if (!client || !this.admit(report)) return;
    try {
      const error = new Error(report.message);
      error.name = report.name;
      error.stack = [
        `${report.name}: ${report.message}`,
        ...report.frames.map((f) => `    ${f}`),
      ].join('\n');
      client.captureException(
        error,
        report.businessId
          ? businessDistinctId(report.businessId)
          : SERVER_DISTINCT_ID,
        {
          $process_person_profile: false,
          http_status: report.status,
          http_method: report.method,
          route: report.route,
          ...(report.businessId && {
            $groups: { business: report.businessId },
          }),
        },
      );
    } catch (err) {
      this.logger.debug(`error report dropped: ${(err as Error).message}`);
    }
  }

  private admit(report: ServerErrorReport): boolean {
    const now = this.now();
    const { windowMs, total, maxFingerprints } = ERROR_REPORT_LIMITS;
    if (now - this.windowStart >= windowMs) {
      this.windowStart = now;
      this.windowCount = 0;
    }
    if (this.windowCount >= total) return false;
    const fingerprint = `${report.name}|${report.status}|${report.method}|${report.route}|${report.frames[0] ?? ''}`;
    const last = this.lastReport.get(fingerprint);
    if (last !== undefined && now - last < windowMs) return false;
    if (this.lastReport.size >= maxFingerprints) {
      for (const [k, at] of this.lastReport) {
        if (now - at >= windowMs) this.lastReport.delete(k);
      }
      if (this.lastReport.size >= maxFingerprints) {
        // Oldest-inserted first (Map order).
        for (const oldest of this.lastReport.keys()) {
          this.lastReport.delete(oldest);
          break;
        }
      }
    }
    this.lastReport.delete(fingerprint);
    this.lastReport.set(fingerprint, now);
    this.windowCount += 1;
    return true;
  }

  /**
   * The flag values local evaluation gives, or null when it can't answer
   * without the network (no client, no credential, definitions not loaded).
   * `ProductFlagsService` is the only caller.
   */
  localFlags(
    distinctId: string,
    options: {
      groups: Record<string, string>;
      groupProperties: Record<string, Record<string, string>>;
      personProperties: Record<string, string>;
      flagKeys: string[];
    },
  ): Promise<Record<string, unknown>> | null {
    const client = this.client;
    if (!client || !this.flagsConfigured) return null;
    try {
      // Without loaded definitions `getAllFlags` would fetch them first:
      // never on a request.
      if (!client.isLocalEvaluationReady()) return null;
      return client.getAllFlags(distinctId, {
        ...options,
        onlyEvaluateLocally: true,
        disableGeoip: true,
      });
    } catch {
      return null;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.shutdown(POSTHOG_CLIENT_SETTINGS.shutdownTimeoutMs);
    } catch (err) {
      this.logger.warn(
        `Product analytics shutdown flush failed: ${(err as Error).message}`,
      );
    }
  }
}
