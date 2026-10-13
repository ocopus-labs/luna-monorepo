import { shouldReloadKiosk } from '@ocopus/client-core';
import { updated } from '$app/state';
import { pwa } from '$lib/pwa/pwa.svelte';

/**
 * Kiosk upkeep for the order boards and the kitchen display (public-display-
 * tracking-brief §4.1.7, D20; pwa-brief §4.6). Call from a component;
 * everything stops on unmount.
 */

interface WakeLockSentinelLike {
  release(): Promise<void>;
  addEventListener(type: 'release', fn: () => void): void;
}

/**
 * Keep the screen on. Re-requested whenever the page becomes visible again
 * (the browser drops the lock when it hides); skipped quietly where the API
 * is missing or refused. `enabled` (reactive) turns it off, e.g. the till
 * keeps the screen on only on a Counter POS device (NAT-04).
 */
export function useWakeLock(enabled: () => boolean = () => true): void {
  $effect(() => {
    if (!enabled()) return;
    const wakeLock = (
      navigator as Navigator & {
        wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
      }
    ).wakeLock;
    if (!wakeLock) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let stopped = false;
    const request = async () => {
      if (stopped || document.visibilityState !== 'visible' || sentinel) return;
      try {
        sentinel = await wakeLock.request('screen');
        sentinel.addEventListener('release', () => (sentinel = null));
        if (stopped) void sentinel.release();
      } catch {
        sentinel = null;
      }
    };
    const onVisible = () => void request();
    void request();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release().catch(() => undefined);
    };
  });
}

/**
 * Reload once a day at 04:00 business time after 12 h open, and at the next
 * quiet minute after a deploy (SvelteKit's `updated`, checked every 30 min,
 * or a new service worker waiting). `busy` is true while the screen is
 * mid-work (a ready takeover, a ticket being bumped); a reload waits for it.
 *
 * Kiosks never show the update toast (pwa-brief §5.2): a waiting worker is
 * applied here, right before the reload, so the page comes back on the new
 * version. It waits up to 5 s for the switch, then reloads anyway.
 */
export function useKioskReload(timeZone: () => string, busy: () => boolean): void {
  $effect(() => {
    const openedAt = Date.now();
    const minute = setInterval(() => {
      if (
        shouldReloadKiosk({
          openedAt,
          now: Date.now(),
          timeZone: timeZone(),
          deployed: updated.current || pwa.state === 'update-ready',
          busy: busy(),
        })
      ) {
        if (pwa.waiting) pwa.applyUpdate({ fallbackMs: 5_000 });
        else location.reload();
      }
    }, 60_000);
    const deploy = setInterval(() => void updated.check().catch(() => false), 30 * 60_000);
    return () => {
      clearInterval(minute);
      clearInterval(deploy);
    };
  });
}
