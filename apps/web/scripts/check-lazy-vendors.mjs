#!/usr/bin/env node
/**
 * PostHog plan PR 3: the product analytics SDK never reaches the first
 * render. Fails the build when any chunk in the first-render closure of the
 * root layout, the staff POS or the guest QR menu (`first-render.mjs`)
 * carries a posthog-js or rrweb marker: the SDK must load only through the
 * gate's dynamic `import()` after consent.
 *
 * About presence, not size: there are no build-failing size gates
 * (`bundle-report.mjs` reports sizes as information). Also fails when a
 * measured route can't be found, so the guard can't pass by measuring nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { firstRenderClosures } from './first-render.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitDir = join(here, '..', process.env.KIT_OUT_DIR ?? '.svelte-kit');

/** Strings only posthog-js (any bundle) or rrweb contain. */
export const LAZY_VENDOR_MARKERS = ['__PosthogExtensions__', '[PostHog.js]', 'rrweb'];

const closures = firstRenderClosures(kitDir);
if (!closures) {
  console.error('lazy-vendors: no client manifest (build first, with build.manifest on)');
  process.exit(1);
}
const hits = [];
const missing = [];
let checked = 0;
for (const { label, files } of closures.routes) {
  if (!files) {
    // The app builds (build:spa) have no guest pages.
    if (!(process.env.KIT_TARGET === 'spa' && label === 'guest QR menu')) missing.push(label);
    continue;
  }
  for (const f of files) {
    const path = join(closures.dir, f);
    if (!existsSync(path)) continue;
    checked++;
    const text = readFileSync(path, 'utf8');
    for (const marker of LAZY_VENDOR_MARKERS) {
      if (text.includes(marker)) hits.push(`${label}: ${f}: ${marker}`);
    }
  }
}
if (missing.length) {
  console.error(`lazy-vendors: routes not found in this build: ${missing.join(', ')}`);
  process.exit(1);
}
if (hits.length) {
  console.error('lazy-vendors: the product analytics SDK reached a first-render chunk:');
  for (const hit of hits) console.error(`  ${hit}`);
  console.error(
    'posthog-js loads only through $lib/analytics (dynamic import after consent); never import it statically.',
  );
  process.exit(1);
}
console.log(`lazy-vendors: ${checked} first-render files, no posthog-js or rrweb`);
