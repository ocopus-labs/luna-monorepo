#!/usr/bin/env node
/**
 * Route JS report (perf plan §2.6.4), printed after every `vite build` and
 * `build:spa`, beside the precache report: the **JS loaded before first
 * render** for a few entry routes (the root layout on every route, the guest
 * QR menu, the staff POS), i.e. the static import closure of SvelteKit's
 * entry, `app.js` and the route's nodes, gzipped. Lazy chunks (`import()`)
 * are not counted.
 *
 * Information, never a gate: over `ROOT_SOFT_GZ` it prints a warning so
 * growth stays visible in the build log, and always exits 0.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const manifestPath = join(out, '.vite', 'manifest.json');
if (existsSync(manifestPath)) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const keys = Object.keys(manifest);
  const kitEntry = keys.find((k) => k.endsWith('/runtime/client/entry.js'));
  const appEntry = keys.find((k) => k.endsWith('client-optimized/app.js'));

  // nodes/N.js → the route files it re-exports.
  const nodesDir = join(kitDir, 'generated', 'client-optimized', 'nodes');
  const nodeSource = new Map();
  if (existsSync(nodesDir)) {
    for (const name of readdirSync(nodesDir)) {
      nodeSource.set(name.replace(/\.js$/, ''), readFileSync(join(nodesDir, name), 'utf8'));
    }
  }
  /** Node keys whose files match every one of `parts` (the layouts and the page of a route). */
  function nodesFor(...parts) {
    const found = [];
    for (const part of parts) {
      for (const [n, src] of nodeSource) {
        // The app build compiles a filtered copy of the routes (`src/.spa-routes`).
        // `…/+layout.` matches a layout node whether it has a component or only a load.
        const end = part.endsWith('.') ? '' : '"';
        if (
          src.includes(`src/routes/${part}${end}`) ||
          src.includes(`src/.spa-routes/${part}${end}`)
        ) {
          found.push(n);
        }
      }
    }
    // Manifest keys are relative to the project root (`<outDir>/generated/…`).
    return found
      .map((n) => keys.find((k) => k.endsWith(`client-optimized/nodes/${n}.js`)))
      .filter((k) => k && manifest[k]);
  }

  function closure(roots) {
    const seen = new Set();
    const stack = [...roots];
    while (stack.length) {
      const key = stack.pop();
      if (!key || seen.has(key) || !manifest[key]) continue;
      seen.add(key);
      for (const dep of manifest[key].imports ?? []) stack.push(dep);
    }
    const files = new Set();
    for (const key of seen) files.add(manifest[key].file);
    let rawJs = 0;
    let gzJs = 0;
    for (const f of files) {
      rawJs += raw(f);
      gzJs += gz(f);
    }
    return { files: files.size, raw: rawJs, gz: gzJs, list: [...files] };
  }

  const base = [kitEntry, appEntry];
  const routes = [
    ['root (every route)', nodesFor('+layout.svelte'), 1],
    [
      'guest QR menu',
      nodesFor(
        '+layout.svelte',
        '(store)/+layout.svelte',
        '(store)/order/[slug]/[table]/+page.svelte',
      ),
      3,
    ],
    [
      'staff POS',
      nodesFor(
        '+layout.svelte',
        '(protected)/+layout.svelte',
        '(protected)/[business]/[slug]/+layout.svelte',
        '(protected)/[business]/[slug]/pos/+layout.',
        '(protected)/[business]/[slug]/pos/+page.svelte',
      ),
      5,
    ],
  ];
  for (const [label, nodes, wanted] of routes) {
    if (nodes.length < wanted) {
      console.log(`bundle: ${label}: not in this build`);
      continue;
    }
    const c = closure([...base, ...nodes]);
    console.log(
      `bundle: ${label}: ${c.files} JS files, ${kb(c.raw)} raw / ${kb(c.gz)} gz before first render`,
    );
    if (label.startsWith('root')) {
      const top = c.list
        .map((f) => [gz(f), f])
        .sort((a, b) => b[0] - a[0])
        .slice(0, 5);
      for (const [size, f] of top) console.log(`  ${kb(size).padStart(7)} gz  ${f}`);
      if (c.gz > ROOT_SOFT_GZ) {
        console.warn(`bundle: root JS is over ${kb(ROOT_SOFT_GZ)} gz (a soft line, not a failure)`);
      }
    }
  }
} else {
  console.log('bundle: no client manifest (build.manifest off?)');
}
