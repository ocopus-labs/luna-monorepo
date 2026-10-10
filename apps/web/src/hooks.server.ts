import type { Handle, ServerInit } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { DEFAULT_BUSINESS_PALETTE, isBusinessPalette } from '@ocopus/domain';
import { serverConfig } from '$lib/server/env';

/** Fail fast on a bad environment (FND-FR-101): the server refuses to start. */
export const init: ServerInit = () => {
  serverConfig();
};

/**
 * No session lookup here on purpose: `public` routes must never consult the
 * staff session (FND-FR-20). Each route group's layout does its own check.
 */
export const handle: Handle = async ({ event, resolve }) => {
  // Dev only: ?palette= previews a palette on any page (design reviews).
  const asked = dev ? event.url.searchParams.get('palette') : null;
  if (isBusinessPalette(asked)) event.locals.palette = asked;
  const response = await resolve(event, {
    // The business palette (set by the tenant and setup loads) paints the
    // first response, so it never flashes; everything else uses the default.
    transformPageChunk: ({ html }) =>
      html.replace('%ocopus.palette%', event.locals.palette ?? DEFAULT_BUSINESS_PALETTE),
  });
  response.headers.set('x-content-type-options', 'nosniff');
  const path = event.url.pathname;
  // Tracking tokens are bearer secrets (PRD 06 §8, PRD 19 PUB-FR-03): no
  // referrer leaves the tracker, and no store page is indexed.
  // Unsubscribe links are the same kind of bearer token (customers-brief §5.8).
  const isTracker = path.startsWith('/order/track/') || path.startsWith('/unsubscribe/');
  response.headers.set(
    'referrer-policy',
    isTracker ? 'no-referrer' : 'strict-origin-when-cross-origin',
  );
  if (
    path.startsWith('/order/') ||
    path.startsWith('/order-online/') ||
    path.startsWith('/unsubscribe/')
  ) {
    response.headers.set('x-robots-tag', 'noindex');
  }
  response.headers.set('x-frame-options', 'DENY');
  return response;
};
