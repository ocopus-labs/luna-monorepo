#!/usr/bin/env node
/**
 * The service worker's precache size (pwa-brief §4.4, PWA-11), printed after
 * every `vite build`: the bytes a staff device downloads on first install.
 * Warns over 4 MB and fails the build over 8 MB. If chunks for rarely used
 * areas dominate, leave them to the "on first use" path instead.
 *
 * It reads the URL list from the built worker itself, so it measures exactly
 * what `install` fetches.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', process.env.KIT_OUT_DIR ?? '.svelte-kit', 'output', 'client');
const WARN = 4 * 1024 * 1024;
const FAIL = 8 * 1024 * 1024;

const swPath = join(out, 'service-worker.js');
if (!existsSync(swPath)) {
  console.log('precache: no service worker in this build');
  process.exit(0);
}

const source = readFileSync(swPath, 'utf8');
const urls = new Set();
// The bundler may quote with " or `; the base path is prefixed at runtime.
for (const [, url] of source.matchAll(
  /["`](\/(?:_app\/immutable\/|icons\/)[^"`]+|\/favicon\.svg)["`]/g,
)) {
  if (!url.endsWith('.map')) urls.add(url);
}
// Files the worker leaves out of `install` (guest/public-only code,
// `src/lib/pwa/precache-scope.ts`): still in its `build` list, never fetched.
const skipPath = join(out, '..', 'precache-skip.json');
const skipped = existsSync(skipPath) ? JSON.parse(readFileSync(skipPath, 'utf8')) : [];
for (const url of skipped) urls.delete(url);

let total = 0;
let gzipped = 0;
let largest = [];
for (const url of urls) {
  const file = join(out, url);
  if (!existsSync(file)) continue;
  const size = statSync(file).size;
  total += size;
  gzipped += /\.(woff2|png)$/.test(url) ? size : gzipSync(readFileSync(file)).length;
  largest.push([size, url]);
}
largest = largest.sort((a, b) => b[0] - a[0]).slice(0, 5);

const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;
console.log(
  `precache: ${urls.size} files, ${mb(total)} (about ${mb(gzipped)} over the wire; warn ${mb(WARN)}, fail ${mb(FAIL)})`,
);
if (skipped.length) console.log(`  ${skipped.length} guest/public-only files left to runtime caching`);
for (const [size, url] of largest) console.log(`  ${mb(size).padStart(9)}  ${url}`);
if (total > FAIL) {
  console.error('precache: over the 8 MB budget');
  process.exit(1);
}
if (total > WARN) console.warn('precache: over the 4 MB warning line');
