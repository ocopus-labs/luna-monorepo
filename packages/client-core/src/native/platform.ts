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
