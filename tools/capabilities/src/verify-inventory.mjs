#!/usr/bin/env node
// Cross-checks the capability manifest against the regex route inventory
// (docs/api-audit/routes.json, from docs/api-audit/extract-routes.js): the two
// extractors are independent, so agreeing on the method+path set (and on
// which controllers are mounted) is evidence neither misses a route.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const manifest = JSON.parse(
  fs.readFileSync(path.join(repo, 'packages/domain/generated/capabilities.json'), 'utf8'),
);
const inventory = JSON.parse(fs.readFileSync(path.join(repo, 'docs/api-audit/routes.json'), 'utf8'));

const key = (method, p, mounted) => `${method} ${p}${mounted ? '' : ' (unmounted)'}`;
const fromManifest = new Set(manifest.routes.map((r) => key(r.method, r.routePath, r.mounted)));
const fromInventory = new Set(inventory.map((r) => key(r.method, r.path, r.mounted)));

const onlyManifest = [...fromManifest].filter((k) => !fromInventory.has(k));
const onlyInventory = [...fromInventory].filter((k) => !fromManifest.has(k));
console.log(`manifest ${fromManifest.size} routes, inventory ${fromInventory.size} routes`);
if (onlyManifest.length || onlyInventory.length) {
  console.log('only in manifest:', onlyManifest);
  console.log('only in inventory:', onlyInventory);
  process.exit(1);
}
console.log('method+path sets (and mounted flags) are identical');
