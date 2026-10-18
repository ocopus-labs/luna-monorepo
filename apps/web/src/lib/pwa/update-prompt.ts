import { m } from '@ocopus/i18n/messages';
import type { PwaState } from './pwa.svelte';

/**
 * The update toast's state table (pwa-brief §5.2, D-A8, PWA-09). Pure, so
 * every row is unit-tested; `UpdatePrompt.svelte` turns it into a toast.
 */
export type UpdateView =
  /** A new version is waiting and nothing is in flight: Reload. */
  | 'ready'
  /** Waiting, but a sale, payment or sync is in flight: Reload when done. */
  | 'deferred'
  /** Another tab applied the new version; this tab runs the old code. */
  | 'elsewhere';

export interface UpdateInputs {
  readonly state: PwaState;
  readonly updatedElsewhere: boolean;
  /** KDS and hall board: they update at their own reload moment, never a toast. */
  readonly kiosk: boolean;
  /** A surface's `deferUpdatesWhile` predicate is true. */
  readonly deferred: boolean;
  /** "Reload when done" was tapped: the switch happens on its own. */
  readonly pendingApply: boolean;
  /** "Later" was tapped and the snooze hasn't run out. */
  readonly snoozed: boolean;
}

export function updateView(i: UpdateInputs): UpdateView | null {
  if (i.kiosk || i.snoozed) return null;
  if (i.updatedElsewhere) return 'elsewhere';
  if (i.state !== 'update-ready' || i.pendingApply) return null;
  return i.deferred ? 'deferred' : 'ready';
}

/** Apply now: the user already tapped "Reload when done" and the work is finished. */
export function shouldAutoApply(
  i: Pick<UpdateInputs, 'state' | 'pendingApply' | 'deferred'>,
): boolean {
  return i.state === 'update-ready' && i.pendingApply && !i.deferred;
}

/** "Later" hides the toast until the page is shown again, at most once per 2 h. */
export const SNOOZE_MS = 2 * 60 * 60_000;

export function snoozeOver(snoozedAt: number | null, now: number): boolean {
  return snoozedAt === null || now - snoozedAt >= SNOOZE_MS;
}

// Getters: each read gives the words in the UI language now.
export const UPDATE_COPY = {
  ready: {
    get title() {
      return m.pwa_update_available();
    },
    get description() {
      return m.pwa_update_ready_body();
    },
    get action() {
      return m.common_reload();
    },
  },
  deferred: {
    get title() {
      return m.pwa_update_available();
    },
    get description() {
      return m.pwa_update_deferred_body();
    },
    get action() {
      return m.pwa_update_reload_when_done();
    },
  },
  elsewhere: {
    get title() {
      return m.pwa_update_elsewhere();
    },
    get description() {
      return m.pwa_update_elsewhere_body();
    },
    get action() {
      return m.common_reload();
    },
  },
  offline: {
    get title() {
      return m.pwa_update_offline();
    },
    get description() {
      return m.pwa_update_offline_body();
    },
  },
};

/** The work surfaces that take the whole screen and reload themselves (KDS, hall board). */
export function isKioskPath(pathname: string): boolean {
  return /^\/[^/]+\/[^/]+\/kitchen-display(?:\/|$)/.test(pathname);
}
