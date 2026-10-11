#!/usr/bin/env node
/**
 * Two production builds of the web app, `pwa-v1` and `pwa-v2`, side by side
 * in `.pwa-builds/` (gitignored), for the update specs (pwa-brief §9
 * `update-flow`, `kiosk-update`). They differ only in their version, which
 * is all a deploy changes for the worker: a new script, a new cache name and
 * a new `updated` signal.
 *
 *   node tests/pwa/build-versions.mjs
 */
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '../..');
for (const version of ['pwa-v1', 'pwa-v2']) {
  console.log(`building ${version}…`);
  execSync('pnpm exec vite build', {
    cwd: web,
    stdio: 'inherit',
    env: { ...process.env, GIT_SHA: version, KIT_OUT_DIR: `.pwa-builds/${version}` },
  });
}
