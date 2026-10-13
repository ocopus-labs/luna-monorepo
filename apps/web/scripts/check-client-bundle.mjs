#!/usr/bin/env node
/**
 * TAURI-01 (tauri-offline-brief §3.2): the capability manifest
 * (`@ocopus/domain` `generated/capabilities.json`) and the UI capability map
 * that evaluates it never ship to a client. Run after every `vite build`; it
 * fails the build when any client asset carries a key only they contain.
 *
 * The browser gets answers (the evaluated set from
 * `GET /business/:id/capabilities`), not the rules: the manifest is an
 * annotated map of every API route with its roles and source files.
 *
 * Usage: `node scripts/check-client-bundle.mjs [dir ...]` (default: the
 * SvelteKit client output). The future SPA and Tauri builds point it at
 * their own output.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  dirs.push(join(here, '..', process.env.KIT_OUT_DIR ?? '.svelte-kit', 'output', 'client'));
}

/** Strings only the manifest or the UI capability map contain. */
const MARKERS = [
  // Manifest top level and per-route fields.
  'prefixExclusions',
  'routeCount',
  'allowInactiveBusiness',
  'cacheTtlSeconds',
  // A controller name: manifest routes record theirs.
  'BusinessController',
  // The UI capability map's own field (`ui-capabilities.ts`).
  'explainPlan',
];

const TEXT = /\.(m?js|cjs|json|html|css|map|txt|webmanifest)$/;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (TEXT.test(name) && !name.endsWith('.map')) yield path;
  }
}

let checked = 0;
const hits = [];
for (const dir of dirs) {
  if (!existsSync(dir)) {
    console.error(`client-bundle: ${dir} does not exist (build first)`);
    process.exit(1);
  }
  for (const file of files(dir)) {
    checked++;
    const text = readFileSync(file, 'utf8');
    for (const marker of MARKERS) {
      if (text.includes(marker)) hits.push(`${relative(process.cwd(), file)}: ${marker}`);
    }
  }
}

if (hits.length > 0) {
  console.error('client-bundle: the capability manifest reached a client bundle (TAURI-01):');
  for (const hit of hits) console.error(`  ${hit}`);
  console.error(
    'Import from @ocopus/domain/browser and read access from the capability set (uiCapabilities).',
  );
  process.exit(1);
}
console.log(`client-bundle: ${checked} client files, no capability manifest`);
