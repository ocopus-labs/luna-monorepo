import { execSync } from 'node:child_process';
import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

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

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  compilerOptions: { runes: true },
  kit: {
    // Node 24 in Docker (PRD 00 FND-FR-103). `node build` serves it; PORT,
    // HOST and ORIGIN come from the environment (see .env.example).
    adapter: adapter({
      out: process.env.KIT_OUT_DIR ? `${process.env.KIT_OUT_DIR}/node` : 'build',
      precompress: true,
    }),
    env: { publicPrefix: 'PUBLIC_' },
    // The PWA update tests build two versions side by side
    // (tests/pwa/build-versions.mjs).
    ...(process.env.KIT_OUT_DIR ? { outDir: process.env.KIT_OUT_DIR } : {}),
    // Registered by hand from the staff shell only (pwa-brief D-A2): the
    // default would register it on guest and public pages too.
    serviceWorker: { register: false },
    // `updated` from `$app/state` checks every 30 min app-wide, so the update
    // toast and the kiosk reload both see a deploy (§4.5).
    version: { name: versionName(), pollInterval: 30 * 60_000 },
  },
};

export default config;
