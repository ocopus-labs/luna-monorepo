import type { ClientRuntime } from '@ocopus/client-core';
import type { ProductFlagValues } from '@ocopus/domain/browser';

/**
 * Who gets a session recording (PostHog plan §1.10, PR 4). Pure, so the
 * rules are unit-tested; decided before anything replay-related is
 * imported, so an unsampled session never downloads the recorder.
 *
 * - Web, PWA and the Windows app: `PUBLIC_POSTHOG_REPLAY_SAMPLE` (0.1).
 * - The Android app: never (it doesn't even load posthog-js), unless the
 *   API turned `replay_android` on for this person or business: then every
 *   session (the flag is aimed at one device or business).
 * - Never the platform console, the kitchen display (long sessions, a page
 *   that changes all day), a page with a token or code in its route, or
 *   anything outside the staff screens. A tab that opens on the kitchen
 *   display isn't sampled at all.
 */

export function replayRate(
  runtime: ClientRuntime,
  flags: ProductFlagValues,
  webRate: number,
): number {
  if (runtime === 'capacitor-android') return flags.replay_android ? 1 : 0;
  return Number.isFinite(webRate) ? Math.min(1, Math.max(0, webRate)) : 0;
}

export function isKitchenRoute(routeId: string | null): boolean {
  return (
    !!routeId && /^\/\(protected\)\/\[business\]\/\[slug\]\/kitchen-display(?:\/|$)/.test(routeId)
  );
}

/** Whether a page may be recorded at all (a sampled session pauses elsewhere). */
export function recordableRoute(routeId: string | null): boolean {
  if (!routeId || !routeId.startsWith('/(protected)/')) return false;
  if (routeId === '/(protected)/admin' || routeId.startsWith('/(protected)/admin/')) return false;
  if (isKitchenRoute(routeId)) return false;
  // A route with a token or code in it (none under the staff screens today).
  return !/\[{1,2}(?:token|code)\]{1,2}/.test(routeId);
}

/**
 * Guest pages (PR 5) a guest who allowed analytics may be recorded on: the
 * two menus only. Never a checkout (the pay step), the tracker (its URL is
 * a bearer token), a `/t/<code>` short link, the account or the notice.
 */
const GUEST_RECORDABLE = new Set(['/(store)/order/[slug]/[table]', '/(store)/order-online/[slug]']);

export function guestRecordableRoute(routeId: string | null): boolean {
  return !!routeId && GUEST_RECORDABLE.has(routeId);
}

const KEY = 'ocopus:replay-sample';

export interface SampleDeps {
  readonly random?: () => number;
  /** Where the tab's decision is kept (sessionStorage), so a reload doesn't re-roll. */
  readonly store?: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Which routes may be recorded (default: the staff screens, `recordableRoute`). */
  readonly recordable?: (routeId: string | null) => boolean;
  /** The sessionStorage key (guests keep their own). */
  readonly key?: string;
}

/**
 * Whether this tab records, decided once per tab and rate: a reload keeps
 * the answer; a changed rate rolls again. A tab that starts on the kitchen
 * display (or any page that may not be recorded) isn't sampled, and that
 * isn't kept, so the next tab decides afresh.
 */
export function sampleReplay(
  rate: number,
  startRoute: string | null,
  deps: SampleDeps = {},
): boolean {
  if (!(rate > 0) || !(deps.recordable ?? recordableRoute)(startRoute)) return false;
  const key = deps.key ?? KEY;
  const store = deps.store === undefined ? safeSessionStorage() : deps.store;
  try {
    const saved = store?.getItem(key);
    if (saved) {
      const [r, s] = saved.split(':');
      if (Number(r) === rate) return s === '1';
    }
  } catch {
    // Unreadable: roll.
  }
  const sampled = rate >= 1 || (deps.random ?? Math.random)() < rate;
  try {
    store?.setItem(key, `${rate}:${sampled ? 1 : 0}`);
  } catch {
    // Not kept: this page still uses the answer.
  }
  return sampled;
}

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}
