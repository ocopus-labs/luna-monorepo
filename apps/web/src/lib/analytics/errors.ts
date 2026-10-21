import { productAnalytics } from './gate';

/**
 * Client error tracking (PostHog plan §1.11, PR 4): uncaught errors and
 * unhandled promise rejections (not `console.error`) go to the gate from the
 * first script on, on every surface (web, PWA, the Windows and Android
 * apps). The gate keeps up to 10 as plain strings until it knows whether the
 * person consented, rate-limits them and sends them through whichever
 * transport loads (the SDK, or the lite beacon on Android); `sanitizeEvent`
 * scrubs every message and stack.
 *
 * Installed once by `hooks.client.ts` (`init`); SvelteKit's own
 * `handleError` reports load and render errors the same way.
 */
let installed = false;

export function installErrorCapture(target: Window = window): void {
  if (installed) return;
  installed = true;
  target.addEventListener('error', (event) => {
    // A failed <img>/<script> load is an `error` event without an error: not ours to report.
    if (!(event instanceof ErrorEvent) || (!event.error && !event.message)) return;
    productAnalytics.captureError(event.error ?? event.message, 'onerror', false);
  });
  target.addEventListener('unhandledrejection', (event) => {
    productAnalytics.captureError(event.reason, 'onunhandledrejection', false);
  });
}
