import { uiDateLocale } from '@ocopus/client-core';
import { IS_SPA } from '$lib/platform';
import { reachability } from './reachability.svelte';
import { offlineMode } from './read-only.svelte';

/**
 * One offline state for the whole shell (OFF-04b, offline-write-brief §12.2):
 * the app builds are offline when the API doesn't answer, either because
 * they started cold without it (READ-08, `offlineMode`) or because it went
 * away while open (`reachability`, not `navigator.onLine`). The banner,
 * every `Section` and every `ErrorState` read this one flag, so offline is
 * one calm warning plus saved data, never a stack of red errors.
 *
 * The web build never goes into this state (it has the browser's own
 * offline handling and keeps nothing to show).
 */
class OfflineState {
  /** The open business's time zone (the tenant layout sets it). */
  zone = $state<string | null>(null);

  /** The API can't be reached right now (app builds only). */
  get active(): boolean {
    return IS_SPA && (offlineMode.readOnly || !reachability.online);
  }

  /**
   * When what's on screen was last saved from the server: the shell's
   * saved time on a cold start, else the last answer before the drop.
   */
  get savedAt(): number | null {
    return offlineMode.savedAt ?? reachability.lastOkAt;
  }

  get timeZone(): string | undefined {
    return offlineMode.timeZone ?? this.zone ?? undefined;
  }
}

export const offlineState = new OfflineState();

/** "10:42" in the business time zone (24 h), or null. */
export function savedClock(at: number | null | undefined, timeZone?: string): string | null {
  if (!at) return null;
  try {
    return new Intl.DateTimeFormat(uiDateLocale(), {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone,
    }).format(at);
  } catch {
    return null;
  }
}
