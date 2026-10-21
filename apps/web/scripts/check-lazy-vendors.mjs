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
 *
 * PR 4: session replay's recorder (`$lib/analytics/replay.ts`) must exist as
 * a lazy chunk of its own, outside every first-render closure; the build
 * fails if no chunk carries it (the guard would then prove nothing).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { firstRenderClosures } from './first-render.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitDir = join(here, '..', process.env.KIT_OUT_DIR ?? '.svelte-kit');

/** Strings only posthog-js (any bundle) or rrweb contain. */
export const LAZY_VENDOR_MARKERS = [
  '__PosthogExtensions__',
  '[PostHog.js]',
  'rrweb',
  'initSessionRecording',
];
/** Only the replay chunk (posthog-js's lazy recorder) contains this. */
const RECORDER_MARKER = 'initSessionRecording';

const closures = firstRenderClosures(kitDir);
if (!closures) {
  console.error('lazy-vendors: no client manifest (build first, with build.manifest on)');
  process.exit(1);
}
const hits = [];
const missing = [];
let checked = 0;
const firstRender = new Set();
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
    firstRender.add(f);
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
// The recorder chunk: present, and in no first-render closure.
const chunksDir = join(closures.dir, '_app', 'immutable', 'chunks');
const recorder = existsSync(chunksDir)
  ? readdirSync(chunksDir).filter(
      (f) =>
        f.endsWith('.js') && readFileSync(join(chunksDir, f), 'utf8').includes(RECORDER_MARKER),
    )
  : [];
if (!recorder.length) {
  console.error(
    'lazy-vendors: no session replay recorder chunk in this build ($lib/analytics/replay.ts)',
  );
  process.exit(1);
}
const eager = recorder.filter((f) => firstRender.has(`_app/immutable/chunks/${f}`));
if (eager.length) {
  console.error(
    `lazy-vendors: the replay recorder is in a first-render chunk: ${eager.join(', ')}`,
  );
  process.exit(1);
}
console.log(
  `lazy-vendors: ${checked} first-render files, no posthog-js or rrweb; replay recorder lazy (${recorder.join(', ')})`,
);
