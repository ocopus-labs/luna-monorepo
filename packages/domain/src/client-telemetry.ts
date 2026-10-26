/**
 * Client read-layer metrics (read-layer-brief §10.3, READ-06 / BE-READ-04):
 * the closed list of what a staff device may report to
 * `POST /api/v1/telemetry/client`. Names, numbers and a few enum tags only:
 * no free text, no ids, no URLs, no business data, so nothing personal can
 * ride along. The API validates against these lists and keeps aggregates.
 */

export const CLIENT_METRICS = [
  // Boot (§10.2): navigation start → first real content.
  'boot.pos_menu_visible_ms',
  'boot.kds_board_visible_ms',
  // Read cache (counts since the page loaded).
  'rc.restore_hit',
  'rc.restore_miss',
  'rc.writes',
  'rc.quota_skip',
  'rc.quota_evictions',
  'rc.decrypt_failures',
  'rc.stale_drops',
  'rc.evicted',
  // Storage (bytes the origin uses, `navigator.storage.estimate()`).
  'storage.usage_bytes',
  // Images (Resource Timing; Cloudinary sends `Timing-Allow-Origin: *`).
  'img.requests',
  'img.cache_hits',
  'img.transfer_bytes',
  'img.errors',
  'img.fallbacks',
  // Prefetch (§7.4).
  'prefetch.urls',
  'prefetch.skipped',
  // RX-18 (CAT-10b): incremental menu refreshes (client-core `onMenuSync`).
  // `sync_full`: no held copy; `sync_delta` / `sync_unchanged`: folded or
  // nothing moved; `resync_*`: a held copy, but the full menu had to come.
  'menu.sync_full',
  'menu.sync_delta',
  'menu.sync_unchanged',
  'menu.resync_full',
  'menu.resync_gap',
  'menu.resync_projection',
  'menu.resync_shape',
  'menu.resync_error',
] as const;
export type ClientMetricName = (typeof CLIENT_METRICS)[number];

export const CLIENT_METRIC_SHELLS = ['web', 'pwa', 'tauri', 'capacitor-android', 'spa'] as const;
export type ClientMetricShell = (typeof CLIENT_METRIC_SHELLS)[number];

export const CLIENT_METRIC_BOOTS = ['warm', 'cold', 'offline'] as const;
export type ClientMetricBoot = (typeof CLIENT_METRIC_BOOTS)[number];

/** Device class buckets (`navigator.deviceMemory` GB), never the exact model. */
export const CLIENT_METRIC_MEMORY = ['low', 'mid', 'high', 'unknown'] as const;
export type ClientMetricMemory = (typeof CLIENT_METRIC_MEMORY)[number];

export interface ClientMetric {
  readonly name: ClientMetricName;
  /** A finite number in [0, {@link CLIENT_METRIC_MAX_VALUE}]. */
  readonly value: number;
}

export interface ClientMetricBatch {
  readonly shell: ClientMetricShell;
  readonly boot: ClientMetricBoot;
  readonly memory: ClientMetricMemory;
  readonly metrics: readonly ClientMetric[];
}

/** At most this many metrics in one batch. */
export const CLIENT_METRIC_BATCH_MAX = 40;
/** Values above this are refused (1e10: ten GB in bytes, ~115 days in ms). */
export const CLIENT_METRIC_MAX_VALUE = 1e10;
/** Share of sessions that report at all (§10.3: sampled). */
export const CLIENT_METRIC_SAMPLE_RATE = 0.1;
/** The API accepts at most this many batches per user per minute. */
export const CLIENT_METRIC_BATCHES_PER_MINUTE = 10;

/** `navigator.deviceMemory` → its bucket. */
export function memoryBucket(gb: number | null | undefined): ClientMetricMemory {
  if (typeof gb !== 'number' || !Number.isFinite(gb) || gb <= 0) return 'unknown';
  if (gb <= 2) return 'low';
  if (gb <= 4) return 'mid';
  return 'high';
}

/** A metric the API would accept (known name, finite, in range). */
export function isClientMetric(m: unknown): m is ClientMetric {
  if (!m || typeof m !== 'object') return false;
  const { name, value } = m as { name?: unknown; value?: unknown };
  return (
    typeof name === 'string' &&
    (CLIENT_METRICS as readonly string[]).includes(name) &&
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= CLIENT_METRIC_MAX_VALUE
  );
}
