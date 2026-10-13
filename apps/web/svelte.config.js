import { execSync } from 'node:child_process';
import nodeAdapter from '@sveltejs/adapter-node';
import staticAdapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { prepareSpaRoutes } from './scripts/spa-routes.mjs';

/**
 * The deploy's version: the git SHA, so `$service-worker` `version`, the SW
 * cache names and SvelteKit's `updated` agree (pwa-brief §4.9). `GIT_SHA`
 * wins (CI, Docker); else the checkout's HEAD; else a timestamp.
 */
function versionName() {
  if (process.env.GIT_SHA) return process.env.GIT_SHA;
  try {
    return execSync('git rev-parse --short=12 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return String(Date.now());
  }
}

/**
 * One route tree, two adapters (tauri-offline-brief §3.1, TAURI-02):
 * `KIT_TARGET=spa` builds the staff SPA the native shells embed; anything
 * else is the adapter-node web build (SSR), unchanged.
 */
const spa = process.env.KIT_TARGET === 'spa';
const outDir = process.env.KIT_OUT_DIR;

function adapter() {
  if (!spa) {
    // Node 24 in Docker (PRD 00 FND-FR-103). `node build` serves it; PORT,
    // HOST and ORIGIN come from the environment (see .env.example).
    return nodeAdapter({ out: outDir ? `${outDir}/node` : 'build', precompress: true });
  }
  // The SPA: static files plus an `index.html` fallback for every route
  // (`ssr = false` in the root `+layout.ts`). Nothing is prerendered.
  const out = outDir ? `${outDir}/spa` : 'build-spa';
  return staticAdapter({ pages: out, assets: out, fallback: 'index.html', strict: true });
}

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  compilerOptions: { runes: true },
  kit: {
    adapter: adapter(),
    env: { publicPrefix: 'PUBLIC_' },
    // The PWA update tests build two versions side by side
    // (tests/pwa/build-versions.mjs).
    ...(outDir ? { outDir } : {}),
    ...(spa
      ? {
          // SPA only: a copy of `src/routes` without `(public)` (bar the two
          // pages the staff app links to), `(store)` and the web server's
          // endpoints, which also fails the build if a staff route still has
          // a server load (scripts/spa-routes.mjs explains why a filtered
          // copy: SvelteKit has no route exclusion, and adapter-static with
          // a fallback doesn't fail on a leftover server load). No service
          // worker: the shells bundle the app and update with it.
          files: { routes: prepareSpaRoutes(), serviceWorker: 'src/no-service-worker' },
        }
      : {}),
    // Registered by hand from the staff shell only (pwa-brief D-A2): the
    // default would register it on guest and public pages too.
    serviceWorker: { register: false },
    // `updated` from `$app/state` checks every 30 min app-wide, so the update
    // toast and the kiosk reload both see a deploy (§4.5).
    version: { name: versionName(), pollInterval: 30 * 60_000 },
  },
};

export default config;
