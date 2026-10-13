import { buildAssetLinks } from '$lib/server/assetlinks';
import { serverConfig } from '$lib/server/env';
import type { RequestHandler } from './$types';

/**
 * Android App Links statement (NAT-03). Must be served as JSON over https
 * with no redirect, at exactly this path on the app domain. Web build only:
 * the SPA build leaves it out (scripts/spa-routes.mjs).
 */
export const GET: RequestHandler = () =>
  new Response(JSON.stringify(buildAssetLinks(serverConfig().serverEnv)), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  });
