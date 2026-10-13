import { IS_SPA } from '$lib/platform';

/**
 * One route tree, two adapters (tauri-offline-brief §3.1, TAURI-02). The web
 * build (adapter-node) renders on the server; the SPA build (`KIT_TARGET=spa`,
 * adapter-static with an `index.html` fallback) renders only in the browser,
 * so every load in it is universal and talks to the API through client-core.
 * Nothing is prerendered in either.
 */
export const ssr = !IS_SPA;
export const prerender = false;
