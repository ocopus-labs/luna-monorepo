import { shouldReloadKiosk } from '@ocopus/client-core';
import { updated } from '$app/state';

/**
 * Kiosk upkeep for the public order board (public-display-tracking-brief
 * §4.1.7, D20). Call from a component; everything stops on unmount.
 */

interface WakeLockSentinelLike {
  release(): Promise<void>;
  addEventListener(type: 'release', fn: () => void): void;
}

/**
 * Keep the screen on. Re-requested whenever the page becomes visible again
 * (the browser drops the lock when it hides); skipped quietly where the API
 * is missing or refused.
 */
export function useWakeLock(): void {
  $effect(() => {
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
 * quiet minute after a deploy (SvelteKit's `updated`, checked every 30 min).
 * `busy` is true while a ready takeover is on screen; a reload waits for it.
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
          deployed: updated.current,
          busy: busy(),
        })
      ) {
        location.reload();
      }
    }, 60_000);
    const deploy = setInterval(() => void updated.check().catch(() => false), 30 * 60_000);
    return () => {
      clearInterval(minute);
      clearInterval(deploy);
    };
  });
}
