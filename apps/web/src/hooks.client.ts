import type { ClientInit, HandleClientError } from '@sveltejs/kit';
import { installErrorCapture } from '$lib/analytics/errors';
import { productAnalytics } from '$lib/analytics/gate';

/**
 * Client error tracking (PostHog plan §1.11, PR 4). `init` listens for
 * uncaught errors and unhandled rejections from the start; `handleError`
 * reports the unexpected errors SvelteKit catches in loads and rendering.
 * Both only hand the gate strings: nothing is sent unless the person
 * consented (it waits, at most 10, until that is known), and every report
 * is scrubbed and rate-limited. The returned error is SvelteKit's default
 * (`{ message }`), so the error pages are unchanged.
 */
export const init: ClientInit = () => {
  installErrorCapture();
};

export const handleError: HandleClientError = ({ error, status }) => {
  // A page that doesn't exist isn't a bug.
  if (status === 404) return;
  productAnalytics.captureError(error, 'sveltekit', false);
};
