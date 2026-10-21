#!/usr/bin/env node
/**
 * `pnpm --filter web build:spa` (TAURI-02): the staff SPA (`KIT_TARGET=spa`,
 * adapter-static, `build-spa/`, or `$KIT_OUT_DIR/spa`) the Tauri and
 * Capacitor shells embed. A wrapper so the env var works on every shell
 * (Windows `cmd` has no `VAR=x cmd`).
 *
 * Build-time env: `PUBLIC_API_BASE` (the API origin the app calls; set it
 * for a shell, whose origin is never the API's), `PUBLIC_DISTRIBUTION`
 * (`web|play|appstore|sideload`, default `web`) and the other `PUBLIC_*`
 * values, which are baked into `_app/env.js` (no server reads them later).
 *
 * After the build, the client bundle check (no capability manifest in a
 * client asset) and the lazy-vendor check (no posthog-js in a first-render
 * chunk) run over the SPA output too. A `PUBLIC_POSTHOG_KEY` without an
 * absolute https `PUBLIC_POSTHOG_HOST` fails before building. Last,
 * `sourcemaps.mjs` uploads and deletes the maps (`POSTHOG_SOURCEMAPS=upload`)
 * or checks there are none.
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spaPosthogProblem } from './posthog-env.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, KIT_TARGET: 'spa' };

// OFF-02c: without pinned offline grant keys the app trusts the keys the API
// publishes (fine for development and staging). Production app builds must
// pin them, or a device store written by an attacker could carry its own key.
if (!process.env.PUBLIC_OFFLINE_GRANT_KEYS?.trim()) {
  console.warn(
    'build-spa: PUBLIC_OFFLINE_GRANT_KEYS is empty: offline grants are checked against the keys the API publishes. Pin them for production app builds.',
  );
}
// The Playwright test doubles (an unencrypted outbox and PIN store in web
// storage) must never ship in an app: only a `web` distribution may carry
// them (OFF-04).
if (
  process.env.VITE_E2E_PIN_BRIDGE === '1' &&
  (process.env.PUBLIC_DISTRIBUTION ?? 'web') !== 'web'
) {
  console.error(
    'build-spa: VITE_E2E_PIN_BRIDGE=1 is for test builds only (PUBLIC_DISTRIBUTION=web).',
  );
  process.exit(1);
}
// Product analytics (PostHog plan §1.8): an app has no `/ingest` to send to.
const posthogProblem = spaPosthogProblem(process.env);
if (posthogProblem) {
  console.error(`build-spa: ${posthogProblem}`);
  process.exit(1);
}
const out = process.env.KIT_OUT_DIR
  ? join(process.env.KIT_OUT_DIR, 'spa')
  : join(root, 'build-spa');

const vite = join(
  dirname(createRequire(import.meta.url).resolve('vite/package.json')),
  'bin',
  'vite.js',
);

function run(args, cleanup = () => {}) {
  const result = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
  cleanup();
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// The filtered route copy `svelte.config.js` writes (scripts/spa-routes.mjs)
// is only for this build.
run([vite, 'build'], () =>
  rmSync(join(root, 'src', '.spa-routes'), { recursive: true, force: true }),
);
run([join(root, 'scripts', 'check-client-bundle.mjs'), out]);
run([join(root, 'scripts', 'check-lazy-vendors.mjs')]);
run([join(root, 'scripts', 'bundle-report.mjs')]);
// Last: source maps (PostHog plan PR 6) are uploaded and deleted, or checked
// absent; an app shell never embeds one.
run([join(root, 'scripts', 'sourcemaps.mjs'), '--spa', out]);
