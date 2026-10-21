#!/usr/bin/env node
/**
 * Route JS report (perf plan §2.6.4), printed after every `vite build` and
 * `build:spa`, beside the precache report: the **JS loaded before first
 * render** for a few entry routes (the root layout on every route, the guest
 * QR menu, the staff POS), i.e. the static import closure of SvelteKit's
 * entry, `app.js` and the route's nodes, gzipped (`first-render.mjs`). Lazy
 * chunks (`import()`) are not counted.
 *
 * Information, never a gate: over `ROOT_SOFT_GZ` it prints a warning so
 * growth stays visible in the build log, and always exits 0.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { firstRenderClosures } from './first-render.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitDir = join(here, '..', process.env.KIT_OUT_DIR ?? '.svelte-kit');
const out = join(kitDir, 'output', 'client');
/** Soft line: a printed warning, never a failure. */
const ROOT_SOFT_GZ = 200 * 1024;

const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
const gzCache = new Map();
function gz(file) {
  if (!gzCache.has(file)) {
    const path = join(out, file);
    gzCache.set(file, existsSync(path) ? gzipSync(readFileSync(path)).length : 0);
  }
  return gzCache.get(file);
}
const raw = (file) => (existsSync(join(out, file)) ? statSync(join(out, file)).size : 0);

// ── JS before first render ────────────────────────────────────────────────
const closures = firstRenderClosures(kitDir);
if (closures) {
  for (const { label, files } of closures.routes) {
    if (!files) {
      console.log(`bundle: ${label}: not in this build`);
      continue;
    }
    let rawJs = 0;
    let gzJs = 0;
    for (const f of files) {
      rawJs += raw(f);
      gzJs += gz(f);
    }
    console.log(
      `bundle: ${label}: ${files.length} JS files, ${kb(rawJs)} raw / ${kb(gzJs)} gz before first render`,
    );
    if (label.startsWith('root')) {
      const top = files
        .map((f) => [gz(f), f])
        .sort((a, b) => b[0] - a[0])
        .slice(0, 5);
      for (const [size, f] of top) console.log(`  ${kb(size).padStart(7)} gz  ${f}`);
      if (gzJs > ROOT_SOFT_GZ) {
        console.warn(`bundle: root JS is over ${kb(ROOT_SOFT_GZ)} gz (a soft line, not a failure)`);
      }
    }
  }
} else {
  console.log('bundle: no client manifest (build.manifest off?)');
}
