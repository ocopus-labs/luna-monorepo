import { recordableRoute } from './replay-policy';

/**
 * When a sampled session's recorder runs (PostHog plan §1.10, PR 4). Only
 * sampled sessions build one. It records only while every condition holds
 * and stops (the SDK's `stopSessionRecording`) the moment one doesn't;
 * when they all hold again it starts again (a new full snapshot):
 *
 * - the gate allows sending (consent, no admin acting as them, not the
 *   console, online: offline it stops and restarts when the device is back);
 * - the route may be recorded (`recordableRoute`: staff screens only, not
 *   the kitchen display or the console);
 * - nothing private is on screen: a `[data-private]` element in an open
 *   dialog, or one marked `data-private="pause"` (keypads, the app lock, the
 *   device PIN screens). A keypad's digits are buttons, so blocking their
 *   pixels isn't enough: the taps would still show where they landed;
 * - the session has recorded less than `capMs` (30 minutes) in this tab.
 */

/** Something private on screen pauses the recording. */
export const PRIVATE_PAUSE_SELECTOR = [
  '[data-private="pause"]',
  '[role="dialog"][data-private]',
  '[role="dialog"] [data-private]',
  '[role="alertdialog"][data-private]',
  '[role="alertdialog"] [data-private]',
  '[aria-modal="true"][data-private]',
  '[aria-modal="true"] [data-private]',
].join(', ');

/** What the recorder never sees: media, canvases, frames and anything marked private. */
export const REPLAY_BLOCK_SELECTOR =
  'img, picture, video, canvas, svg image, iframe, [data-private]';

export interface ReplayDriver {
  start(): void;
  stop(): void;
}

export interface ReplayControlOptions {
  /** Calls `onChange(private)` now and whenever it changes; returns a disposer. */
  readonly watchPrivate: (onChange: (isPrivate: boolean) => void) => () => void;
  readonly capMs?: number;
  /** Which routes may be recorded (default `recordableRoute`; guests: `guestRecordableRoute`). */
  readonly recordable?: (routeId: string | null) => boolean;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export interface ReplayControl {
  context(ctx: { allowed: boolean; route: string | null }): void;
  readonly recording: boolean;
  dispose(): void;
}

export function createReplayControl(driver: ReplayDriver, o: ReplayControlOptions): ReplayControl {
  const capMs = o.capMs ?? 30 * 60_000;
  const recordable = o.recordable ?? recordableRoute;
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let allowed = false;
  let route: string | null = null;
  let hidden = false;
  let capped = false;
  let recording = false;
  let disposed = false;
  let cap: unknown = null;

  function update() {
    const want = !disposed && allowed && !hidden && !capped && recordable(route);
    if (want === recording) return;
    recording = want;
    try {
      if (want) driver.start();
      else driver.stop();
    } catch {
      // Replay never breaks a screen.
    }
    if (want && cap === null) {
      cap = setTimer(() => {
        capped = true;
        update();
      }, capMs);
    }
  }

  const unwatch = o.watchPrivate((isPrivate) => {
    hidden = isPrivate;
    update();
  });

  return {
    context(ctx) {
      allowed = ctx.allowed;
      route = ctx.route;
      update();
    },
    get recording() {
      return recording;
    },
    dispose() {
      disposed = true;
      update();
      unwatch();
      if (cap !== null) clearTimer(cap);
    },
  };
}

/**
 * `watchPrivate` over the page: one MutationObserver (only in sampled
 * sessions) that re-checks `PRIVATE_PAUSE_SELECTOR` on each batch of DOM
 * changes, synchronously so the recorder stops in the same task.
 */
export function watchPrivateDom(root: Document = document) {
  return (onChange: (isPrivate: boolean) => void): (() => void) => {
    let last: boolean | null = null;
    const check = () => {
      const now = !!root.querySelector(PRIVATE_PAUSE_SELECTOR);
      if (now !== last) {
        last = now;
        onChange(now);
      }
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(root.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-private', 'role', 'aria-modal'],
    });
    return () => observer.disconnect();
  };
}
