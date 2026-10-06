import type { Handle, ServerInit } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { DEFAULT_BUSINESS_PALETTE, isBusinessPalette } from '@ocopus/client-core';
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
  response.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  response.headers.set('x-frame-options', 'DENY');
  return response;
};
