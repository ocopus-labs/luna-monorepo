/**
 * Offline read-only mode (READ-08, read-layer-brief §6.3): the app builds
 * opened with no network, from what this device saved. While it is on:
 *
 * - every screen shows saved data only, with the offline banner;
 * - every write is refused before it leaves the page (`guardOfflineWrite`,
 *   wired into the API transport), on top of each surface disabling its
 *   controls: no order, no payment, no status change, nothing. The server
 *   stays the authority; the offline *grant* (writes) is OFF-02.
 *
 * It ends when a load reaches the server again.
 */

class OfflineMode {
  /** True while the shell was opened from saved data with no network. */
  readOnly = $state(false);
  /** When the business shell shown was saved (server clock, epoch ms). */
  savedAt = $state<number | null>(null);
  /** The business timezone for the banner's time. */
  timeZone = $state<string | null>(null);

  enter(): void {
    this.readOnly = true;
  }

  setShell(savedAt: number | null, timeZone: string | null): void {
    this.savedAt = savedAt;
    this.timeZone = timeZone;
  }

  leave(): void {
    this.readOnly = false;
    this.savedAt = null;
    this.timeZone = null;
  }
}

export const offlineMode = new OfflineMode();

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function methodOf(input: RequestInfo | URL, init?: RequestInit): string {
  const fromInit = init?.method;
  if (fromInit) return fromInit.toUpperCase();
  if (typeof Request !== 'undefined' && input instanceof Request) return input.method.toUpperCase();
  return 'GET';
}

/**
 * The outbox's replay (`POST …/sync/commands`, OFF-03b/04): it only sends
 * commands already captured and signed on this device, so it may go out the
 * moment the server answers again, before the shell has reloaded.
 */
const SYNC_PATH = /^\/api\/v1\/business\/[^/]+\/sync\/commands$/;
export function isOutboxSync(input: RequestInfo | URL): boolean {
  try {
    /* eslint-disable svelte/prefer-svelte-reactivity -- a parse, not state */
    const url =
      typeof input === 'string'
        ? new URL(input, 'http://x')
        : input instanceof URL
          ? input
          : new URL(input.url);
    /* eslint-enable svelte/prefer-svelte-reactivity */
    return SYNC_PATH.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * Wrap a `fetch` so a write is refused while offline read-only. It fails the
 * way a dropped connection does (a `TypeError`), so every screen shows its
 * existing "can't reach the server" state; nothing is queued or retried.
 */
export function guardOfflineWrite(base: typeof fetch): typeof fetch {
  return (input, init) => {
    if (
      offlineMode.readOnly &&
      !SAFE_METHODS.has(methodOf(input, init)) &&
      !isOutboxSync(input)
    ) {
      return Promise.reject(new TypeError('Offline: this device is read only until it reconnects.'));
    }
    return base(input, init);
  };
}
