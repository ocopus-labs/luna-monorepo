import {
  createReadTelemetry,
  detectRuntime,
  menuSyncMetric,
  onMenuSync,
  sendClientMetrics,
  summariseImages,
  type ImageTiming,
  type ReadTelemetry,
} from '@ocopus/client-core';
import { memoryBucket, type ClientMetricName, type ClientMetricShell } from '@ocopus/domain/browser';
import { browser } from '$app/environment';
import { publicEnv } from '$lib/env';
import { IS_SPA } from '$lib/platform';
import { browserStaffClient } from '$lib/session/staff';
import { offlineMode } from '$lib/offline/read-only.svelte';
import { readCache } from './store';

/**
 * Read-layer measurement for this tab (READ-06, read-layer-brief §10):
 * `performance.mark` for the boot milestones always; a sampled 10% of
 * sessions also send the closed metric set (boot times, read-cache counters,
 * image cache hits and bytes from Resource Timing, storage used) to the
 * API's aggregate sink every 5 minutes and when the tab hides. Nothing is
 * sent while offline, and nothing personal is ever part of it.
 */

export let readTelemetry: ReadTelemetry | null = null;

/** A boot milestone only means something early in the page's life. */
const BOOT_WINDOW_MS = 30_000;
const FLUSH_EVERY_MS = 5 * 60_000;

/** Which shell this page runs in (also the `platform` person property of product analytics). */
export function shell(): ClientMetricShell {
  if (IS_SPA) {
    const runtime = detectRuntime();
    return runtime === 'tauri' ? 'tauri' : runtime === 'capacitor-android' ? 'capacitor-android' : 'spa';
  }
  const standalone = typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;
  return standalone ? 'pwa' : 'web';
}

let seenImages = 0;

function collect(t: ReadTelemetry): void {
  if (readCache) t.readCache(readCache.metrics);
  if (typeof performance?.getEntriesByType === 'function') {
    const entries = performance.getEntriesByType('resource') as unknown as ImageTiming[];
    const fresh = entries.slice(seenImages);
    seenImages = entries.length;
    const s = summariseImages(fresh, publicEnv().PUBLIC_CLOUDINARY_CLOUD_NAME);
    t.count('img.requests', s.requests);
    t.count('img.cache_hits', s.cacheHits);
    t.count('img.transfer_bytes', s.transferBytes);
  }
}

async function flush(t: ReadTelemetry): Promise<void> {
  if (offlineMode.readOnly || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  collect(t);
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.usage !== undefined) t.gauge('storage.usage_bytes', estimate.usage);
  } catch {
    // Not available.
  }
  await t.flush();
}

/** Start measuring once per tab (the protected layout). */
export function startReadTelemetry(): void {
  if (!browser || readTelemetry) return;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const t = createReadTelemetry({
    shell: shell(),
    memory: memoryBucket(nav.deviceMemory),
    send: (batch) => sendClientMetrics(browserStaffClient(), batch),
  });
  readTelemetry = t;
  if (offlineMode.readOnly) t.setBoot('offline');
  if (!t.sampled) return;
  // RX-18: how the till's menu refreshes went (delta, unchanged, resync and why).
  onMenuSync((o) => t.count(menuSyncMetric(o), 1));
  setInterval(() => void flush(t), FLUSH_EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush(t);
  });
}

/**
 * A boot milestone (`navigationStart` → first real content, §10.2). Marked
 * with `performance.mark` always; recorded once per tab, only early in the
 * page's life (a later client navigation isn't a boot).
 */
export function markBoot(name: Extract<ClientMetricName, `boot.${string}`>): void {
  if (!browser || typeof performance === 'undefined') return;
  const at = performance.now();
  try {
    performance.mark(name.replace(/^boot\./, '').replace(/_ms$/, ''));
  } catch {
    // Marks are best effort.
  }
  if (at > BOOT_WINDOW_MS || !readTelemetry) return;
  if (!offlineMode.readOnly) {
    readTelemetry.setBoot((readCache?.metrics.restoreHit ?? 0) > 0 ? 'warm' : 'cold');
  }
  readTelemetry.boot(name, at);
}
