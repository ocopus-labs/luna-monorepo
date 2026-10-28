#!/usr/bin/env node
/**
 * UI-3: the fast static Storybook the visual baselines are shot from.
 *
 *   pnpm --filter @ocopus/ui build-storybook:fast   → storybook-static-fast/
 *
 * `STORYBOOK_FAST=1` turns `svelte-docgen` off (.storybook/main.ts) and
 * `--test` skips the docs pages and source maps. Same stories, same CSS, so
 * the canvases match the full build; only Docs loses its prop tables. Prints
 * the wall time so the numbers in the PR can be re-measured.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const started = Date.now();
const result = spawnSync(
  'pnpm',
  ['exec', 'storybook', 'build', '--test', '--quiet', '-o', 'storybook-static-fast'],
  {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, STORYBOOK_FAST: '1' },
  },
);
const seconds = Math.round((Date.now() - started) / 1000);
console.log(
  `build-storybook:fast ${result.status === 0 ? 'done' : 'FAILED'} in ${Math.floor(seconds / 60)}m ${seconds % 60}s`,
);
process.exit(result.status ?? 1);
