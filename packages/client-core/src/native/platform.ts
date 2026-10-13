import type { DevicePlatform } from '@ocopus/domain/browser';

/**
 * Build-time distribution channel (native-apps-brief §5.3): where this build
 * of the staff app ships. `web` is the hosted app, the PWA and the Tauri
 * desktop app; `play`, `appstore` and `sideload` are the store and APK builds,
 * which must not show purchase UI (no Upgrade buttons, prices or "buy on the
 * web" links). Set with `PUBLIC_DISTRIBUTION` at SPA build time.
 */
export const DISTRIBUTIONS = ['web', 'play', 'appstore', 'sideload'] as const;
export type Distribution = (typeof DISTRIBUTIONS)[number];

/** `PUBLIC_DISTRIBUTION` → a channel; empty means `web`, anything unknown throws (fail the build). */
export function parseDistribution(raw: string | null | undefined): Distribution {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value) return 'web';
  if ((DISTRIBUTIONS as readonly string[]).includes(value)) return value as Distribution;
  throw new Error(
    `PUBLIC_DISTRIBUTION must be one of ${DISTRIBUTIONS.join(', ')} (got "${raw ?? ''}")`,
  );
}

/** A store or sideload build (Play, App Store, Sunmi/iMin/APK). */
export function isStoreDistribution(distribution: Distribution): boolean {
  return distribution !== 'web';
}

/**
 * Whether this build may show purchase UI: Upgrade CTAs, prices, plan
 * checkout and trial banners. Only `web` may (native-apps-brief §5.3).
 *
 * TODO(NAT-07, native-apps-brief §5.3): the billing screens, plan-locked
 * notices and banners read this to render the neutral store copy ("Not
 * included in this business's plan.", read-only plan name). Nothing reads it
 * yet; this is only the build-time plumbing.
 */
export function allowsPurchaseUi(distribution: Distribution): boolean {
  return distribution === 'web';
}

/**
 * The device platform an enrolling device reports (`x-ocopus-device-platform`),
 * from the user agent. Only a label for Settings › Devices; never trusted.
 */
export function detectDevicePlatform(userAgent: string): DevicePlatform {
  const ua = userAgent.toLowerCase();
  if (/android/.test(ua)) return 'android';
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/windows/.test(ua)) return 'windows';
  if (/mac os x|macintosh/.test(ua)) return 'macos';
  return 'linux';
}

/**
 * Which shell this page runs in (native-apps-brief §4.1 "runtime platform
 * module"), detected at runtime so one SPA artefact serves a plain browser,
 * the Tauri desktop app and the Capacitor phone app. Components ask this (or
 * a capability derived from it), never the user agent.
 *
 * - `capacitor-android` / `capacitor-ios`: Capacitor's native bridge injects
 *   `window.Capacitor` before any page script runs; `isNativePlatform()` is
 *   false for Capacitor's own web fallback, which counts as `web`.
 * - `tauri`: Tauri 2 injects `window.__TAURI_INTERNALS__`.
 * - `web`: everything else (the hosted app, the PWA, a static host).
 */
export type ClientRuntime = 'web' | 'tauri' | 'capacitor-android' | 'capacitor-ios';

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
}

export function detectRuntime(scope: unknown = globalThis): ClientRuntime {
  const g = (scope ?? {}) as { Capacitor?: CapacitorGlobal; __TAURI_INTERNALS__?: unknown };
  const cap = g.Capacitor;
  if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
    const platform = typeof cap.getPlatform === 'function' ? cap.getPlatform() : '';
    if (platform === 'android') return 'capacitor-android';
    if (platform === 'ios') return 'capacitor-ios';
  }
  if (g.__TAURI_INTERNALS__) return 'tauri';
  return 'web';
}

/** Whether `runtime` is one of the Capacitor phone/tablet apps. */
export function isCapacitorRuntime(runtime: ClientRuntime): boolean {
  return runtime === 'capacitor-android' || runtime === 'capacitor-ios';
}
