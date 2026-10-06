import type { Handle, ServerInit } from '@sveltejs/kit';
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
  const response = await resolve(event);
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  response.headers.set('x-frame-options', 'DENY');
  return response;
};
