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
 *
 * RX-19: the same for the camera scan's wasm decoder (zxing-wasm, loaded by
 * `$lib/scan/camera-scan.ts` only when the native BarcodeDetector is
 * missing): never in a first-render chunk (the till included), and present
 * as a lazy chunk.
 *
 * MAP-1: the same for Mapbox GL JS (`@ocopus/ui/maps` `loadMapbox`, imported
 * only when a map is about to draw): never in a first-render chunk, and
 * present as a lazy chunk (its size is printed, as information).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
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
/** Only zxing-wasm's reader glue contains this (its wasm file name). */
export const ZXING_MARKER = 'zxing_reader.wasm';
/** Only Mapbox GL JS contains this (the class of its canvas wrapper). */
export const MAPBOX_MARKER = 'mapboxgl-canvas-container';

const closures = firstRenderClosures(kitDir);
if (!closures) {
  console.error('lazy-vendors: no client manifest (build first, with build.manifest on)');
  process.exit(1);
}
const hits = [];
const zxingHits = [];
const mapboxHits = [];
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
    if (text.includes(ZXING_MARKER)) zxingHits.push(`${label}: ${f}`);
    if (text.includes(MAPBOX_MARKER)) mapboxHits.push(`${label}: ${f}`);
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
if (zxingHits.length) {
  console.error('lazy-vendors: the camera scan decoder (zxing-wasm) reached a first-render chunk:');
  for (const hit of zxingHits) console.error(`  ${hit}`);
  console.error('zxing-wasm loads only through camera-scan.ts (dynamic import); never import it statically.');
  process.exit(1);
}
function chunksWith(marker) {
  return existsSync(chunksDir)
    ? readdirSync(chunksDir).filter(
        (f) => f.endsWith('.js') && readFileSync(join(chunksDir, f), 'utf8').includes(marker),
      )
    : [];
}
const zxing = chunksWith(ZXING_MARKER);
if (!zxing.length) {
  console.error('lazy-vendors: no camera scan decoder chunk in this build ($lib/scan/zxing-reader.ts)');
  process.exit(1);
}
if (mapboxHits.length) {
  console.error('lazy-vendors: Mapbox GL JS reached a first-render chunk:');
  for (const hit of mapboxHits) console.error(`  ${hit}`);
  console.error('mapbox-gl loads only through @ocopus/ui/maps loadMapbox (dynamic import); never import it statically.');
  process.exit(1);
}
const mapbox = chunksWith(MAPBOX_MARKER);
if (!mapbox.length) {
  console.error('lazy-vendors: no Mapbox GL JS chunk in this build (@ocopus/ui/maps engine.ts)');
  process.exit(1);
}
const mapboxSize = mapbox
  .map((f) => {
    const raw = readFileSync(join(chunksDir, f));
    return `${f} ${(raw.length / 1024).toFixed(0)} KB, ${(gzipSync(raw).length / 1024).toFixed(0)} KB gz`;
  })
  .join('; ');
console.log(
  `lazy-vendors: ${checked} first-render files, no posthog-js, rrweb, zxing-wasm or mapbox-gl; replay recorder lazy (${recorder.join(', ')}); camera decoder lazy (${zxing.join(', ')}); Mapbox GL lazy (${mapboxSize})`,
);
