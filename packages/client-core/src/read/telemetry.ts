import { unwrap } from '@ocopus/contract';
import {
  CLIENT_METRIC_BATCH_MAX,
  CLIENT_METRIC_SAMPLE_RATE,
  isClientMetric,
  type ClientMetric,
  type ClientMetricBatch,
  type ClientMetricBoot,
  type ClientMetricMemory,
  type ClientMetricName,
  type ClientMetricShell,
} from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import type { ReadMetrics } from './cache';

/**
 * Read-layer measurement (READ-06, read-layer-brief §10): boot times, read
 * cache hits and image bytes, logged with `performance.mark` always and sent
 * to `POST /telemetry/client` (BE-READ-04) from a sampled 10% of sessions.
 * Only the domain's closed metric names and numbers: no ids, no URLs.
 */

/** Send one batch (the staff client: cookie on the web, bearer in the apps). */
export async function sendClientMetrics(
  client: PolicyClient,
  batch: ClientMetricBatch,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/telemetry/client', {
      body: {
        shell: batch.shell,
        boot: batch.boot,
        memory: batch.memory,
        metrics: batch.metrics.map((m) => ({ name: m.name, value: m.value })),
      },
    }),
  );
}

/** A Resource Timing entry, as much of it as the image summary reads. */
export interface ImageTiming {
  readonly name: string;
  readonly transferSize: number;
  readonly encodedBodySize: number;
  readonly initiatorType: string;
}

export interface ImageSummary {
  readonly requests: number;
  /** Served without a network transfer (HTTP cache or the service worker). */
  readonly cacheHits: number;
  readonly transferBytes: number;
}

const CLOUDINARY = 'https://res.cloudinary.com/';

/**
 * Our cloud's images in a Resource Timing list (§10.3): `transferSize` is
 * readable cross-origin because Cloudinary sends `Timing-Allow-Origin: *`; 0
 * with a body means the bytes came from a cache, not the network.
 */
export function summariseImages(entries: readonly ImageTiming[], cloud: string | null | undefined): ImageSummary {
  const name = cloud?.trim();
  if (!name) return { requests: 0, cacheHits: 0, transferBytes: 0 };
  const prefix = `${CLOUDINARY}${name}/image/upload/`;
  let requests = 0;
  let cacheHits = 0;
  let transferBytes = 0;
  for (const e of entries) {
    if (!e.name.startsWith(prefix)) continue;
    requests += 1;
    if (e.transferSize === 0 && e.encodedBodySize > 0) cacheHits += 1;
    transferBytes += Math.max(0, e.transferSize);
  }
  return { requests, cacheHits, transferBytes };
}

export interface ReadTelemetryOptions {
  readonly shell: ClientMetricShell;
  readonly memory: ClientMetricMemory;
  readonly send: (batch: ClientMetricBatch) => Promise<void>;
  /** Defaults to a {@link CLIENT_METRIC_SAMPLE_RATE} coin flip per session. */
  readonly sampled?: boolean;
  readonly random?: () => number;
}

/** Per-session collector; one per tab. */
export interface ReadTelemetry {
  readonly sampled: boolean;
  /** How this boot started (`warm`: something restored from the device). */
  setBoot(boot: ClientMetricBoot): void;
  /** A boot milestone (the first value per name wins for the session). */
  boot(name: Extract<ClientMetricName, `boot.${string}`>, ms: number): void;
  /** Add to a counter. */
  count(name: ClientMetricName, n: number): void;
  /** Set a gauge (last value wins). */
  gauge(name: ClientMetricName, value: number): void;
  /** Read-cache counters since the last flush (deltas of `ReadCache.metrics`). */
  readCache(metrics: ReadMetrics): void;
  /** The pending batch, or null when there is nothing (or not sampled). */
  take(): ClientMetricBatch | null;
  /** Send the pending batch; never throws. */
  flush(): Promise<void>;
}

const RC_MAP: readonly (readonly [keyof ReadMetrics, ClientMetricName])[] = [
  ['restoreHit', 'rc.restore_hit'],
  ['restoreMiss', 'rc.restore_miss'],
  ['writes', 'rc.writes'],
  ['quotaSkip', 'rc.quota_skip'],
  ['quotaEvictions', 'rc.quota_evictions'],
  ['decryptFailures', 'rc.decrypt_failures'],
  ['staleDrops', 'rc.stale_drops'],
  ['evicted', 'rc.evicted'],
];

export function createReadTelemetry(opts: ReadTelemetryOptions): ReadTelemetry {
  const sampled = opts.sampled ?? (opts.random ?? Math.random)() < CLIENT_METRIC_SAMPLE_RATE;
  let bootKind: ClientMetricBoot = 'cold';
  const boots = new Map<ClientMetricName, number>();
  const sentBoots = new Set<ClientMetricName>();
  const counters = new Map<ClientMetricName, number>();
  const gauges = new Map<ClientMetricName, number>();
  const lastRc = new Map<keyof ReadMetrics, number>();

  const take = (): ClientMetricBatch | null => {
    const metrics: ClientMetric[] = [];
    for (const [name, value] of boots) {
      if (!sentBoots.has(name)) metrics.push({ name, value });
    }
    for (const [name, value] of counters) if (value > 0) metrics.push({ name, value });
    for (const [name, value] of gauges) metrics.push({ name, value });
    const valid = metrics.filter(isClientMetric).slice(0, CLIENT_METRIC_BATCH_MAX);
    for (const m of valid) if (boots.has(m.name)) sentBoots.add(m.name);
    counters.clear();
    gauges.clear();
    if (!sampled || valid.length === 0) return null;
    return { shell: opts.shell, boot: bootKind, memory: opts.memory, metrics: valid };
  };

  return {
    sampled,
    setBoot(boot) {
      bootKind = boot;
    },
    boot(name, ms) {
      if (boots.has(name) || !Number.isFinite(ms) || ms < 0) return;
      boots.set(name, Math.round(ms));
    },
    count(name, n) {
      if (!Number.isFinite(n) || n <= 0) return;
      counters.set(name, (counters.get(name) ?? 0) + n);
    },
    gauge(name, value) {
      if (Number.isFinite(value) && value >= 0) gauges.set(name, Math.round(value));
    },
    readCache(metrics) {
      for (const [field, name] of RC_MAP) {
        const now = metrics[field];
        const delta = now - (lastRc.get(field) ?? 0);
        lastRc.set(field, now);
        if (delta > 0) counters.set(name, (counters.get(name) ?? 0) + delta);
      }
    },
    take,
    async flush() {
      const batch = take();
      if (!batch) return;
      try {
        await opts.send(batch);
      } catch {
        // Measurement never bothers the user.
      }
    },
  };
}
